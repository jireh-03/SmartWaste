
"""Local SortCycle dashboard and single-station MySQL API."""

import argparse
import hmac
import json
import os
import secrets
import mysql.connector

from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, urlsplit

from dotenv import load_dotenv
from PIL import Image

from classifier import Model

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

DATASET_DIR = ROOT / "dataset"
MATERIALS = ("paper", "plastic")

OUTCOMES = {
    "actuated": "Gate actuated",
    "full": "Held · bin full",
    "invalid_distance": "Held · sensor unavailable",
    "low_confidence": "Held · low confidence",
    "disabled": "Held · gate disabled",
}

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
    return type(value) in (int, float) and low <= value <= high


def bins_from(value):
    if not isinstance(value, dict):
        raise ValueError("Expected both bin readings.")

    result = {}

    for label in MATERIALS:
        reading = value.get(label)

        if not isinstance(reading, dict):
            raise ValueError(f"Missing {label} reading.")

        fill = reading.get("fill")
        distance = reading.get("distance_cm")

        if fill is not None and not number(fill, 0, 100):
            raise ValueError("Fill must be 0–100 or null.")

        if distance is not None and not number(distance, 0, 400):
            raise ValueError("Distance must be 0–400 cm or null.")

        result[label] = {
            "fill": fill,
            "distance_cm": distance,
        }

    return result


class Station:
    def __init__(self, state, model_path, device_id, threshold):
        state.mkdir(parents=True, exist_ok=True)

        # Device authentication token.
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
                "The device token must contain at least "
                "16 ASCII characters."
            )

        # MySQL connection settings.
        self.db_config = {
            "host": os.getenv("DB_HOST", "127.0.0.1"),
            "port": int(os.getenv("DB_PORT", "3306")),
            "database": os.getenv("DB_NAME", "sortcycle_db"),
            "user": os.getenv("DB_USER", "root"),
            "password": os.getenv("DB_PASSWORD", ""),
            "connection_timeout": 5,
            "charset": "utf8mb4",
            "use_unicode": True,
        }

        self.initialize_database()

        self.model = Model(model_path) if model_path.is_file() else None
        self.device = device_id
        self.threshold = threshold

        self.lock = Lock()
        self.frame = None
        self.snapshot = None
        self.alerts = []
        self.full_bins = set()

        # Remote scanning and one-time capture controls.
        # Automatic scanning is disabled by default.
        self.scan_enabled = False
        self.capture_requested = False

    def connect_db(self):
        """Create a new MySQL connection."""
        return mysql.connector.connect(**self.db_config)

    def initialize_database(self):
        """Create required tables and correct older table definitions."""
        db = self.connect_db()

        try:
            cursor = db.cursor()

            cursor.execute("""
                CREATE TABLE IF NOT EXISTS sorting (
                    id VARCHAR(64) PRIMARY KEY,
                    device VARCHAR(100) NOT NULL,
                    label VARCHAR(32) NOT NULL,
                    confidence DOUBLE NULL,
                    outcome VARCHAR(40) NOT NULL,
                    `at` VARCHAR(40) NOT NULL,
                    INDEX idx_sorting_at (`at`),
                    INDEX idx_sorting_device (device)
                ) ENGINE=InnoDB
                  DEFAULT CHARSET=utf8mb4
                  COLLATE=utf8mb4_unicode_ci
            """)

            cursor.execute("""
                CREATE TABLE IF NOT EXISTS training_images (
                    id VARCHAR(64) PRIMARY KEY,
                    device VARCHAR(100) NOT NULL,
                    label VARCHAR(32) NULL,
                    image_path VARCHAR(500) NOT NULL,
                    `at` VARCHAR(40) NOT NULL,
                    INDEX idx_training_at (`at`),
                    INDEX idx_training_device (device)
                ) ENGINE=InnoDB
                  DEFAULT CHARSET=utf8mb4
                  COLLATE=utf8mb4_unicode_ci
            """)

            cursor.execute("""
                CREATE TABLE IF NOT EXISTS telemetry (
                    id VARCHAR(64) PRIMARY KEY,
                    device VARCHAR(100) NOT NULL,
                    paper_distance_cm DOUBLE NULL,
                    paper_fill DOUBLE NULL,
                    plastic_distance_cm DOUBLE NULL,
                    plastic_fill DOUBLE NULL,
                    `at` VARCHAR(40) NOT NULL,
                    INDEX idx_telemetry_at (`at`),
                    INDEX idx_telemetry_device (device)
                ) ENGINE=InnoDB
                  DEFAULT CHARSET=utf8mb4
                  COLLATE=utf8mb4_unicode_ci
            """)

            cursor.execute("""
                ALTER TABLE training_images
                MODIFY label VARCHAR(32) NULL
            """)

            db.commit()
            cursor.close()

        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

        print(
            f"MySQL connected: "
            f"{self.db_config['database']}@"
            f"{self.db_config['host']}",
            flush=True,
        )
    def request_capture(self):
        """Queue one camera capture request for the ESP32."""
        with self.lock:
            self.capture_requested = True

        return {"ok": True, "message": "Capture request queued."}

    def set_scanning(self, enabled):
        """Update the desired automatic scanning state."""
        if type(enabled) is not bool:
            raise ValueError("Scanning state must be true or false.")

        with self.lock:
            self.scan_enabled = enabled

        return self.command()

    def command(self, consume_capture=False):
        """Return commands for the ESP32."""
        with self.lock:
            capture = self.capture_requested
            if consume_capture:
                self.capture_requested = False

            return {
                "ok": True,
                "automatic": self.scan_enabled,
                "capture_once": capture,
            }
    def classify(self, image):
        # Validate uploaded JPEG.
        with Image.open(BytesIO(image)) as capture:
            if (
                capture.format != "JPEG"
                or capture.width * capture.height > Image.MAX_IMAGE_PIXELS
            ):
                raise ValueError(
                    "Expected a JPEG frame of at most 2 megapixels."
                )

            capture.load()

        # Preserve model prediction behavior.
        if self.model:
            label, confidence = self.model.predict(image)
        else:
            label, confidence = "untrained", None

        image_id = secrets.token_hex(12)
        stamp = now()

        # Save the camera image.
        image_dir = DATASET_DIR / "unlabeled"
        image_dir.mkdir(parents=True, exist_ok=True)

        image_path = image_dir / f"{image_id}.jpg"
        temporary_path = image_dir / f"{image_id}.tmp"

        try:
            temporary_path.write_bytes(image)
            temporary_path.replace(image_path)

            db = self.connect_db()

            try:
                cursor = db.cursor()
                cursor.execute(
                    """
                    INSERT INTO training_images
                    (id, device, label, image_path, `at`)
                    VALUES (%s, %s, %s, %s, %s)
                    """,
                    (
                        image_id,
                        self.device,
                        None,
                        str(image_path.relative_to(ROOT)),
                        stamp,
                    ),
                )
                db.commit()
                cursor.close()
            finally:
                db.close()

        except Exception:
            image_path.unlink(missing_ok=True)
            temporary_path.unlink(missing_ok=True)
            raise

        frame = {
            "id": image_id,
            "label": label,
            "confidence": confidence,
            "at": stamp,
        }

        with self.lock:
            self.frame = (frame, image)

        return frame

    def report(self, body):
        if body.get("device_id") != self.device:
            raise ValueError(f"Expected device_id {self.device}.")

        bins = bins_from(body.get("bins"))
        camera = body.get("camera")
        gate = body.get("gate")

        if camera not in ("Ready", "Unavailable") or gate not in (
            "Standby",
            "Disabled",
        ):
            raise ValueError("Invalid component status.")

        event_id = body.get("result_id")
        outcome = body.get("outcome")
        stamp = now()

        with self.lock:
            db = self.connect_db()

            try:
                cursor = db.cursor()

                if event_id is not None:
                    if (
                        not isinstance(event_id, str)
                        or not isinstance(outcome, str)
                        or outcome not in OUTCOMES
                    ):
                        raise ValueError("Invalid sorting report.")

                    cursor.execute(
                        """
                        SELECT outcome
                        FROM sorting
                        WHERE id=%s AND device=%s
                        """,
                        (event_id, self.device),
                    )

                    existing = cursor.fetchone()

                    if existing and existing[0] != outcome:
                        raise ValueError(
                            "Sorting outcome already recorded."
                        )

                    if not existing:
                        frame = self.frame[0] if self.frame else {}

                        if (
                            frame.get("id") != event_id
                            or frame.get("label") not in MATERIALS
                        ):
                            raise ValueError(
                                "Unknown material result. "
                                "Capture a new frame."
                            )

                        cursor.execute(
                            """
                            INSERT INTO sorting
                            (id, device, label, confidence, outcome, `at`)
                            VALUES (%s, %s, %s, %s, %s, %s)
                            """,
                            (
                                event_id,
                                self.device,
                                frame["label"],
                                frame["confidence"],
                                outcome,
                                stamp,
                            ),
                        )

                # Save ultrasonic telemetry.
                cursor.execute(
                    """
                    INSERT INTO telemetry (
                        id, device,
                        paper_distance_cm, paper_fill,
                        plastic_distance_cm, plastic_fill,
                        `at`
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        secrets.token_hex(12),
                        self.device,
                        bins["paper"]["distance_cm"],
                        bins["paper"]["fill"],
                        bins["plastic"]["distance_cm"],
                        bins["plastic"]["fill"],
                        stamp,
                    ),
                )

                # Count successful sorting events.
                counts = dict.fromkeys(MATERIALS, 0)

                cursor.execute(
                    """
                    SELECT label, COUNT(*)
                    FROM sorting
                    WHERE device=%s AND outcome='actuated'
                    GROUP BY label
                    """,
                    (self.device,),
                )

                counts.update(dict(cursor.fetchall()))

                # Retrieve latest activity.
                cursor.execute(
                    """
                    SELECT label, confidence, outcome, `at`
                    FROM sorting
                    WHERE device=%s
                    ORDER BY `at` DESC, id DESC
                    LIMIT 100
                    """,
                    (self.device,),
                )

                rows = cursor.fetchall()

                activity = [
                    dict(
                        label=label,
                        confidence=conf,
                        status=OUTCOMES[result],
                        at=at,
                    )
                    for label, conf, result, at in rows
                ]

                db.commit()
                cursor.close()

            except Exception:
                db.rollback()
                raise
            finally:
                db.close()

            # Full-bin alerts.
            for label, reading in bins.items():
                fill = reading["fill"]

                if fill is None:
                    continue

                if fill >= self.threshold and label not in self.full_bins:
                    self.full_bins.add(label)

                    self.alerts.insert(
                        0,
                        dict(
                            id=secrets.token_hex(8),
                            severity="warning",
                            title=f"{label.capitalize()} bin full",
                            detail=f"Measured fill is {fill}%.",
                            at=stamp,
                        ),
                    )

                if fill < self.threshold:
                    self.full_bins.discard(label)

            self.alerts = self.alerts[:40]

            self.snapshot = dict(
                device_id=self.device,
                updated_at=stamp,
                counts=counts,
                bins=bins,
                activity=activity,
                components=dict(
                    camera=camera,
                    gate=gate,
                    sensors=(
                        "Sampling"
                        if all(
                            b["fill"] is not None
                            for b in bins.values()
                        )
                        else "Check readings"
                    ),
                ),
                notifications=self.alerts.copy(),
                scanning=self.scan_enabled,
            )

        return {"ok": True}

    def telemetry(self):
        with self.lock:
            if self.snapshot is None:
                return None

            result = self.snapshot.copy()
            result["scanning"] = self.scan_enabled

            if self.frame:
                frame = self.frame[0]
                label = (
                    frame["label"]
                    if frame["label"] in MATERIALS
                    else "unknown"
                )

                result["classification"] = dict(
                    label=label,
                    confidence=frame["confidence"],
                    at=frame["at"],
                    image_url=(
                        f'/frames/latest.jpg?id={frame["id"]}'
                    ),
                )

            return result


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
                "Content-Type",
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

    def body(self, limit, content_type):
        if self.headers.get_content_type() != content_type:
            raise ValueError(f"Expected {content_type}.")

        size = int(self.headers.get("Content-Length", "0"))

        if not 0 < size <= limit:
            raise ValueError(f"Body must be 1 to {limit} bytes.")

        data = self.rfile.read(size)

        if len(data) != size:
            raise ValueError("Incomplete request.")

        return data

    def valid_device_token(self, station):
        auth = self.headers.get(
            "Authorization", ""
        ).encode("utf-8")

        expected = f"Bearer {station.token}".encode("ascii")

        return hmac.compare_digest(auth, expected)

    def valid_dashboard_origin(self):
        """Only accept browser controls from this same server origin."""
        origin = self.headers.get("Origin")
        host = self.headers.get("Host", "")

        if not origin or not host:
            return False

        try:
            parsed = urlsplit(origin)

            return (
                parsed.scheme in ("http", "https")
                and parsed.netloc == host
                and parsed.path in ("", "/")
                and not parsed.query
                and not parsed.fragment
                and parsed.username is None
                and parsed.password is None
            )
        except ValueError:
            return False

    def do_OPTIONS(self):
        path = urlsplit(self.path).path

        allowed = path in (
            "/api/health",
            "/api/telemetry",
            "/api/test/telemetry",
            "/api/control/capture",
            "/api/control/scanning",
        )

        self.respond(
            204 if allowed else 404,
            b"",
            "text/plain",
        )

    def do_GET(self):
        url = urlsplit(self.path)
        station = self.server.station

        if url.path in ASSETS:
            filename, mime = ASSETS[url.path]
            file_path = ROOT / "dashboard" / filename

            if not file_path.is_file():
                self.json(404, {"error": "Dashboard asset not found."})
                return

            self.respond(200, file_path.read_bytes(), mime)

        elif url.path == "/api/health":
            self.json(
                200,
                {
                    "ok": True,
                    "model_loaded": station.model is not None,
                    "device_id": station.device,
                    "scanning": station.command()["automatic"],
                },
            )

        elif url.path == "/api/telemetry":
            snapshot = station.telemetry()

            self.json(
                200 if snapshot else 503,
                snapshot or {
                    "error": "Waiting for an ESP32 report."
                },
            )

        elif url.path == "/api/device/command":
            if not self.valid_device_token(station):
                self.json(401, {"error": "Invalid device token."})
                return

            self.json(
                200,
                station.command(consume_capture=True),
            )

        elif url.path == "/frames/latest.jpg":
            # Get the requested image ID.
            frame_id = parse_qs(url.query).get("id", [None])[0]

            # Validate the image ID.
            if (
                not frame_id
                or len(frame_id) != 24
                or any(
                    c not in "0123456789abcdef"
                    for c in frame_id
                )
            ):
                self.json(400, {"error": "Invalid frame ID."})
                return

            # Find the saved image in the dataset.
            image_path = (
                DATASET_DIR / "unlabeled" / f"{frame_id}.jpg"
            )

            if not image_path.is_file():
                self.json(404, {"error": "Saved frame not found."})
                return

            try:
                image_data = image_path.read_bytes()
                self.respond(200, image_data, "image/jpeg")
            except OSError:
                self.json(
                    500,
                    {"error": "Unable to read saved frame."}
                )

        else:
            self.json(404, {"error": "Unknown route."})

    def do_POST(self):
        path = urlsplit(self.path).path
        station = self.server.station

        # Device-only endpoints require the device token.
        if path in (
            "/api/device/classify",
            "/api/device/report",
        ):
            if not self.valid_device_token(station):
                self.json(401, {"error": "Invalid device token."})
                return

        # Dashboard controls require a same-origin browser request.
        if path in (
            "/api/control/scanning",
            "/api/control/capture",
        ):
            if not self.valid_dashboard_origin():
                self.json(
                    403,
                    {"error": "Same-origin dashboard request required."},
                )
                return

        try:
            if path == "/api/device/classify":
                result = station.classify(
                    self.body(524_288, "image/jpeg")
                )

            elif path == "/api/device/report":
                data = json.loads(
                    self.body(32_768, "application/json")
                )

                if not isinstance(data, dict):
                    raise ValueError("Expected a JSON object.")

                result = station.report(data)

            elif path == "/api/control/capture":
                result = station.request_capture()

            elif path == "/api/control/scanning":
                data = json.loads(
                    self.body(1_024, "application/json")
                )

                if not isinstance(data, dict):
                    raise ValueError("Expected a JSON object.")

                if "enabled" not in data or type(data["enabled"]) is not bool:
                    raise ValueError(
                        "The enabled field must be true or false."
                    )

                result = station.set_scanning(data["enabled"])

            elif path == "/api/test/telemetry":
                data = json.loads(
                    self.body(32_768, "application/json")
                )

                if not isinstance(data, dict):
                    raise ValueError("Expected a JSON object.")

                result = {
                    "ok": True,
                    "test": True,
                    "fields": sorted(data),
                }

            else:
                self.json(404, {"error": "Unknown route."})
                return

        except (
            ValueError,
            OSError,
            Image.DecompressionBombError,
        ) as error:
            self.json(400, {"error": str(error)})
            return

        except mysql.connector.Error as error:
            print(f"MySQL request error: {error}", flush=True)
            self.json(503, {"error": "Database temporarily unavailable."})
            return

        self.json(200, result)


def main():
    parser = argparse.ArgumentParser()

    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument(
        "--model",
        type=Path,
        default=ROOT / "model.json",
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
        default=80,
        metavar="PERCENT",
    )
    parser.add_argument(
        "--allow-origin",
        default="",
        help="Exact HTTPS Site origin for CORS, if needed.",
    )

    args = parser.parse_args()

    station = Station(
        args.state_dir,
        args.model,
        args.device_id,
        args.full,
    )

    with ThreadingHTTPServer(
        (args.host, args.port),
        Handler,
    ) as server:
        server.station = station
        server.allowed_origin = args.allow_origin

        model = (
            "loaded"
            if station.model
            else "missing (image collection available)"
        )

        print(
            f"SortCycle on http://{args.host}:{server.server_port}/ "
            f"| model {model}",
            flush=True,
        )

        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
