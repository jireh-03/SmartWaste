
"""Sensor-only Paper and Plastic Bin Monitoring Backend."""

import argparse
import hmac
import json
import os
import secrets

from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, urlsplit

import psycopg
from psycopg.rows import tuple_row
from dotenv import load_dotenv


ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

MATERIALS = ("paper", "plastic")

# Ultrasonic sensor calibration
EMPTY_DISTANCE_CM = 29.0
FULL_DISTANCE_CM = 5.0

DEFAULT_THRESHOLD = 80

ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/icon.svg": ("icon.svg", "image/svg+xml"),
}


def now():
    return datetime.now(timezone.utc).isoformat()


def number(value, low, high):
    return (
        type(value) in (int, float)
        and low <= value <= high
    )


def calculate_fill(distance):
    """Calculate bin fullness from ultrasonic distance."""

    if distance is None:
        return None

    fill = (
        (EMPTY_DISTANCE_CM - distance)
        / (EMPTY_DISTANCE_CM - FULL_DISTANCE_CM)
    ) * 100

    return round(max(0, min(100, fill)), 2)


def validate_bins(value, threshold=DEFAULT_THRESHOLD):
    """Validate paper and plastic sensor readings."""

    if not isinstance(value, dict):
        raise ValueError("Expected paper and plastic readings.")

    result = {}

    for material in MATERIALS:
        reading = value.get(material)

        if not isinstance(reading, dict):
            raise ValueError(f"Missing {material} reading.")

        distance = reading.get("distance_cm")

        if distance is not None and not number(distance, 0.1, 400):
            raise ValueError(
                f"Invalid {material} distance. "
                "Expected a value between 0.1 and 400 cm or null."
            )

        supplied_fill = reading.get("fill_percentage")

        # Also accept the older field name "fill".
        if supplied_fill is None:
            supplied_fill = reading.get("fill")

        if supplied_fill is not None:
            if not number(supplied_fill, 0, 100):
                raise ValueError(
                    f"Invalid {material} fill percentage."
                )

            fill = round(float(supplied_fill), 2)

        else:
            fill = calculate_fill(distance)

        if distance is None:
            fill = None
            status = "Sensor Error"

        elif fill >= threshold:
            status = "Full"

        else:
            status = "Normal"

        result[material] = {
            "distance_cm": distance,
            "fill_percentage": fill,
            "status": status,
        }

    return result


def validate_events(value):
    """Validate insertion event flags from the ESP32."""

    if value is None:
        value = {}

    if not isinstance(value, dict):
        raise ValueError("Events must be a JSON object.")

    result = {}

    for material in MATERIALS:
        event = value.get(material, False)

        if type(event) is not bool:
            raise ValueError(
                f"Invalid {material} insertion event. "
                "Expected true or false."
            )

        result[material] = event

    return result


class Station:

    def __init__(self, state, device_id, threshold):

        state.mkdir(parents=True, exist_ok=True)

        token_path = state / ".device-token"
        self.token = os.environ.get("SORTCYCLE_DEVICE_TOKEN")

        if not self.token:
            try:
                self.token = token_path.read_text(
                    encoding="ascii"
                ).strip()

            except FileNotFoundError:
                self.token = secrets.token_urlsafe(24)

                with os.fdopen(
                    os.open(
                        token_path,
                        os.O_CREAT | os.O_EXCL | os.O_WRONLY,
                        0o600,
                    ),
                    "w",
                    encoding="ascii",
                ) as file:
                    file.write(self.token + "\n")

        if len(self.token) < 16 or not self.token.isascii():
            raise ValueError(
                "Device token must contain at least 16 ASCII characters."
            )

        self.database_url = os.getenv("DATABASE_URL")

        if not self.database_url:
            raise ValueError(
                "DATABASE_URL is missing from your .env file."
            )

        self.device = device_id
        self.threshold = threshold

        self.lock = Lock()

        self.initialize_database()

    def connect_db(self):
        return psycopg.connect(
            self.database_url,
            sslmode="require",
            connect_timeout=10,
            row_factory=tuple_row,
        )

    def initialize_database(self):
        """Create live-state and separate history tables."""

        db = self.connect_db()

        try:
            with db.cursor() as cursor:

                # Paper history
                cursor.execute("""
                    CREATE TABLE IF NOT EXISTS public.paper_bin (
                        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                        device_id TEXT NOT NULL,
                        distance_cm DOUBLE PRECISION,
                        fill_percentage DOUBLE PRECISION,
                        status TEXT NOT NULL DEFAULT 'Normal',
                        recorded_at TIMESTAMPTZ DEFAULT NOW()
                    )
                """)

                # Plastic history
                cursor.execute("""
                    CREATE TABLE IF NOT EXISTS public.plastic_bin (
                        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                        device_id TEXT NOT NULL,
                        distance_cm DOUBLE PRECISION,
                        fill_percentage DOUBLE PRECISION,
                        status TEXT NOT NULL DEFAULT 'Normal',
                        recorded_at TIMESTAMPTZ DEFAULT NOW()
                    )
                """)

                # Latest readings for live dashboard.
                # This table does not store every sensor report.
                cursor.execute("""
                    CREATE TABLE IF NOT EXISTS public.bin_live_state (
                        device_id TEXT NOT NULL,
                        material TEXT NOT NULL,
                        distance_cm DOUBLE PRECISION,
                        fill_percentage DOUBLE PRECISION,
                        status TEXT NOT NULL,
                        recorded_at TIMESTAMPTZ NOT NULL,
                        PRIMARY KEY (device_id, material)
                    )
                """)

                # History indexes
                cursor.execute("""
                    CREATE INDEX IF NOT EXISTS idx_paper_bin_recorded_at
                    ON public.paper_bin (recorded_at DESC)
                """)

                cursor.execute("""
                    CREATE INDEX IF NOT EXISTS idx_plastic_bin_recorded_at
                    ON public.plastic_bin (recorded_at DESC)
                """)

            db.commit()

        except Exception:
            db.rollback()
            raise

        finally:
            db.close()

        print(
            "PostgreSQL connected successfully.",
            flush=True,
        )

    def report(self, body):
        """
        Update live readings on every report.

        Save history only when an insertion event is detected.
        """

        if body.get("device_id") != self.device:
            raise ValueError(
                f"Expected device_id {self.device}."
            )

        bins = validate_bins(
            body.get("bins"),
            self.threshold,
        )

        events = validate_events(body.get("events"))

        # DEBUG: Display insertion event flags received from ESP32.
        print(
            "INSERTION EVENTS:",
            events,
            flush=True,
        )

        # An insertion event must have a valid sensor reading.
        for material in MATERIALS:
            if events[material] and bins[material]["distance_cm"] is None:
                raise ValueError(
                    f"Cannot save {material} insertion with an invalid sensor reading."
                )

        stamp = datetime.now(timezone.utc)
        events_saved = []

        with self.lock:
            with self.connect_db() as db:
                with db.cursor() as cursor:

                    for material in MATERIALS:
                        reading = bins[material]

                        # 1. Always update the latest live reading.
                        cursor.execute("""
                            INSERT INTO public.bin_live_state (
                                device_id,
                                material,
                                distance_cm,
                                fill_percentage,
                                status,
                                recorded_at
                            )
                            VALUES (%s, %s, %s, %s, %s, %s)

                            ON CONFLICT (device_id, material)
                            DO UPDATE SET
                                distance_cm = EXCLUDED.distance_cm,
                                fill_percentage = EXCLUDED.fill_percentage,
                                status = EXCLUDED.status,
                                recorded_at = EXCLUDED.recorded_at
                        """, (
                            self.device,
                            material,
                            reading["distance_cm"],
                            reading["fill_percentage"],
                            reading["status"],
                            stamp,
                        ))

                        # 2. Save history only if insertion was detected.
                        if events[material]:

                            table = (
                                "paper_bin"
                                if material == "paper"
                                else "plastic_bin"
                            )

                            cursor.execute(
                                f"""
                                INSERT INTO public.{table} (
                                    device_id,
                                    distance_cm,
                                    fill_percentage,
                                    status,
                                    recorded_at
                                )
                                VALUES (%s, %s, %s, %s, %s)
                                """,
                                (
                                    self.device,
                                    reading["distance_cm"],
                                    reading["fill_percentage"],
                                    reading["status"],
                                    stamp,
                                ),
                            )

                            events_saved.append(material)

        # DEBUG: Display which history records were actually saved.
        print(
            "HISTORY RECORDS SAVED:",
            events_saved if events_saved else "None",
            flush=True,
        )

        return {
            "ok": True,
            "message": "Live readings updated.",
            "device_id": self.device,
            "bins": bins,
            "events_received": events,
            "events_saved": events_saved,
            "recorded_at": stamp.isoformat(),
        }

    def telemetry(self):
        """Get the latest live readings from bin_live_state."""

        with self.connect_db() as db:
            with db.cursor() as cursor:

                cursor.execute("""
                    SELECT
                        material,
                        distance_cm,
                        fill_percentage,
                        status,
                        recorded_at
                    FROM public.bin_live_state
                    WHERE device_id = %s
                """, (self.device,))

                rows = cursor.fetchall()

        readings = {
            row[0]: row[1:]
            for row in rows
        }

        if (
            "paper" not in readings
            or "plastic" not in readings
        ):
            return None

        def format_reading(row):
            return {
                "distance_cm": row[0],
                "fill": row[1],
                "fill_percentage": row[1],
                "status": row[2],
                "recorded_at": (
                    row[3].isoformat() if row[3] else None
                ),
            }

        return {
            "device_id": self.device,
            "updated_at": now(),
            "bins": {
                "paper": format_reading(readings["paper"]),
                "plastic": format_reading(readings["plastic"]),
            },
            "components": {
                "sensors": "Online",
                "camera": "Not Installed",
                "servo": "Not Installed",
            },
        }

    def history(self, material="all", limit=100, offset=0):
        """Get historical insertion records for paper, plastic, or both."""

        query = """
            SELECT material, id, distance_cm,
                   fill_percentage, status, recorded_at
            FROM (
                SELECT
                    'paper'::TEXT AS material,
                    id,
                    distance_cm,
                    fill_percentage,
                    status,
                    recorded_at
                FROM public.paper_bin
                WHERE device_id = %s

                UNION ALL

                SELECT
                    'plastic'::TEXT AS material,
                    id,
                    distance_cm,
                    fill_percentage,
                    status,
                    recorded_at
                FROM public.plastic_bin
                WHERE device_id = %s
            ) AS readings
        """

        params = [self.device, self.device]

        if material in MATERIALS:
            query += " WHERE material = %s"
            params.append(material)

        query += """
            ORDER BY recorded_at DESC, id DESC, material ASC
            LIMIT %s OFFSET %s
        """

        params.extend([limit + 1, offset])

        with self.connect_db() as db:
            with db.cursor() as cursor:
                cursor.execute(query, params)
                rows = cursor.fetchall()

        has_more = len(rows) > limit
        rows = rows[:limit]

        records = [
            {
                "material": row[0],
                "id": row[1],
                "distance_cm": row[2],
                "fill_percentage": row[3],
                "status": row[4],
                "recorded_at": (
                    row[5].isoformat() if row[5] else None
                ),
            }
            for row in rows
        ]

        return {
            "device_id": self.device,
            "history": records,
            "limit": limit,
            "offset": offset,
            "has_more": has_more,
        }


class Handler(BaseHTTPRequestHandler):

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def respond(self, code, body, content_type):
        self.send_response(code)

        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")

        origin = self.headers.get("Origin")

        if origin and origin == self.server.allowed_origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header(
                "Access-Control-Allow-Methods",
                "GET, POST, OPTIONS",
            )
            self.send_header(
                "Access-Control-Allow-Headers",
                "Content-Type, Authorization",
            )

        self.end_headers()

        if body:
            self.wfile.write(body)

    def json(self, code, data):
        self.respond(
            code,
            json.dumps(data, allow_nan=False).encode("utf-8"),
            "application/json",
        )

    def read_json(self, limit=32768):
        if self.headers.get_content_type() != "application/json":
            raise ValueError("Expected application/json.")

        try:
            size = int(self.headers.get("Content-Length", "0"))

        except ValueError:
            raise ValueError("Invalid Content-Length.")

        if not 0 < size <= limit:
            raise ValueError(
                f"Request body must be 1 to {limit} bytes."
            )

        raw = self.rfile.read(size)

        if len(raw) != size:
            raise ValueError("Incomplete request body.")

        try:
            data = json.loads(raw)

        except (json.JSONDecodeError, UnicodeDecodeError):
            raise ValueError("Invalid JSON.")

        if not isinstance(data, dict):
            raise ValueError("Expected a JSON object.")

        return data

    def valid_device_token(self, station):
        auth = self.headers.get(
            "Authorization", ""
        ).encode("utf-8")

        expected = f"Bearer {station.token}".encode("ascii")

        return hmac.compare_digest(auth, expected)

    def do_OPTIONS(self):
        path = urlsplit(self.path).path

        allowed = path in (
            "/api/health",
            "/api/telemetry",
            "/api/history",
        )

        self.respond(
            204 if allowed else 404,
            b"",
            "text/plain",
        )

    def do_GET(self):
        url = urlsplit(self.path)
        station = self.server.station

        # Dashboard assets
        if url.path in ASSETS:
            filename, mime = ASSETS[url.path]
            file_path = ROOT / "dashboard" / filename

            if not file_path.is_file():
                self.json(
                    404,
                    {"error": "Dashboard asset not found."},
                )
                return

            self.respond(200, file_path.read_bytes(), mime)
            return

        # Backend health
        if url.path == "/api/health":
            try:
                with station.connect_db() as db:
                    with db.cursor() as cursor:
                        cursor.execute("SELECT 1")
                        cursor.fetchone()

                self.json(
                    200,
                    {
                        "ok": True,
                        "database_connected": True,
                        "sensor_only": True,
                        "device_id": station.device,
                        "full_threshold": station.threshold,
                    },
                )

            except psycopg.Error:
                self.json(
                    503,
                    {
                        "ok": False,
                        "database_connected": False,
                    },
                )

            return

        # Latest readings for live dashboard
        if url.path == "/api/telemetry":
            try:
                snapshot = station.telemetry()

                self.json(
                    200 if snapshot else 503,
                    snapshot or {
                        "error": "Waiting for ESP32 sensor readings."
                    },
                )

            except psycopg.Error:
                self.json(
                    503,
                    {"error": "Database temporarily unavailable."},
                )

            return

        # Historical insertion records
        if url.path == "/api/history":
            try:
                params = parse_qs(url.query)

                material = params.get(
                    "material", ["all"]
                )[0].lower()

                limit = int(
                    params.get("limit", ["100"])[0]
                )

                offset = int(
                    params.get("offset", ["0"])[0]
                )

                if material not in ("all", *MATERIALS):
                    self.json(
                        400,
                        {"error": "Invalid material filter."},
                    )
                    return

                if not 1 <= limit <= 500 or offset < 0:
                    self.json(
                        400,
                        {"error": "Invalid limit or offset."},
                    )
                    return

                result = station.history(
                    material=material,
                    limit=limit,
                    offset=offset,
                )

                self.json(200, result)

            except ValueError:
                self.json(
                    400,
                    {"error": "Limit and offset must be integers."},
                )

            except psycopg.Error as error:
                print(
                    f"History query error: {error}",
                    flush=True,
                )

                self.json(
                    503,
                    {"error": "Database temporarily unavailable."},
                )

            return

        self.json(404, {"error": "Unknown route."})

    def do_POST(self):
        path = urlsplit(self.path).path
        station = self.server.station

        if path != "/api/device/report":
            self.json(404, {"error": "Unknown route."})
            return

        if not self.valid_device_token(station):
            self.json(
                401,
                {"error": "Invalid device token."},
            )
            return

        try:
            data = self.read_json()
            result = station.report(data)

            self.json(200, result)

        except ValueError as error:
            self.json(400, {"error": str(error)})

        except psycopg.Error as error:
            print(
                f"PostgreSQL request error: {error}",
                flush=True,
            )

            self.json(
                503,
                {"error": "Database temporarily unavailable."},
            )

        except Exception as error:
            print(
                f"Unexpected request error: {error}",
                flush=True,
            )

            self.json(
                500,
                {"error": "Internal server error."},
            )


def main():
    parser = argparse.ArgumentParser()

    parser.add_argument(
        "--host",
        default=os.environ.get("HOST", "0.0.0.0"),
    )

    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("PORT", "8000")),
    )

    parser.add_argument(
        "--state-dir",
        type=Path,
        default=ROOT / "state",
    )

    parser.add_argument(
        "--device-id",
        default="esp32-s3-cam-01",
    )

    parser.add_argument(
        "--full",
        type=int,
        choices=range(1, 101),
        default=DEFAULT_THRESHOLD,
    )

    parser.add_argument(
        "--allow-origin",
        default="",
        help="Exact HTTPS dashboard origin, if needed.",
    )

    args = parser.parse_args()

    station = Station(
        args.state_dir,
        args.device_id,
        args.full,
    )

    with ThreadingHTTPServer(
        (args.host, args.port),
        Handler,
    ) as server:

        server.station = station
        server.allowed_origin = args.allow_origin

        print(
            f"Paper and Plastic Monitoring on "
            f"http://{args.host}:{server.server_port}/ "
            f"| device {station.device} "
            f"| threshold {station.threshold}%",
            flush=True,
        )

        try:
            server.serve_forever()

        except KeyboardInterrupt:
            print(
                "\nMonitoring server stopped.",
                flush=True,
            )


if __name__ == "__main__":
    main()
