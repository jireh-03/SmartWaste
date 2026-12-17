
"""SortCycle backend: ESP32 camera classification and two-bin monitoring."""

import argparse
import hmac
import json
import os
import secrets

from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, urlsplit

import psycopg
from psycopg.rows import tuple_row
from dotenv import load_dotenv
from PIL import Image

from classifier import Model


ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

DATASET_DIR = ROOT / "dataset"

MATERIALS = ("paper", "plastic")

MAX_IMAGE_BYTES = 524288
MAX_IMAGE_PIXELS = 2_000_000

MIN_CLASSIFICATION_CONFIDENCE = 0.80

OUTCOMES = {
    "classified": "Successfully classified",
    "full": "Classification blocked · bin full",
    "invalid_distance": "Sensor reading unavailable",
    "low_confidence": "Low classification confidence",
}

LEGACY_OUTCOMES = {
    "actuated": "Previously sorted",
    "disabled": "Previously disabled",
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
    return (
        type(value) in (int, float)
        and low <= value <= high
    )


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
        self.frame = None
        self.snapshot = None
        self.alerts = []
        self.full_bins = set()
        self.capture_requested = False

        self.model = (
            Model(model_path)
            if model_path.is_file()
            else None
        )

        self.initialize_database()

    def connect_db(self):
        return psycopg.connect(
            self.database_url,
            sslmode="require",
            connect_timeout=10,
            row_factory=tuple_row,
        )

    def initialize_database(self):
        """Create missing tables without deleting existing records."""

        db = self.connect_db()

        try:
            with db.cursor() as cursor:

                cursor.execute("""
                    CREATE TABLE IF NOT EXISTS public.sorting (
                        id TEXT PRIMARY KEY,
                        device TEXT NOT NULL,
                        label TEXT NOT NULL,
                        confidence DOUBLE PRECISION,
                        outcome TEXT NOT NULL,
                        created_at TIMESTAMPTZ DEFAULT NOW()
                    )
                """)

                cursor.execute("""
                    CREATE TABLE IF NOT EXISTS public.training_images (
                        id TEXT PRIMARY KEY,
                        device TEXT NOT NULL,
                        label TEXT,
                        image_path TEXT NOT NULL,
                        created_at TIMESTAMPTZ DEFAULT NOW()
                    )
                """)

                cursor.execute("""
                    CREATE TABLE IF NOT EXISTS public.telemetry (
                        id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                        device_id TEXT NOT NULL,
                        paper_distance_cm DOUBLE PRECISION,
                        plastic_distance_cm DOUBLE PRECISION,
                        paper_fill_percent DOUBLE PRECISION,
                        plastic_fill_percent DOUBLE PRECISION,
                        device_status TEXT DEFAULT 'online',
                        created_at TIMESTAMPTZ DEFAULT NOW()
                    )
                """)

                cursor.execute("""
                    CREATE INDEX IF NOT EXISTS idx_sorting_created_at
                    ON public.sorting (created_at DESC)
                """)

                cursor.execute("""
                    CREATE INDEX IF NOT EXISTS idx_sorting_device
                    ON public.sorting (device)
                """)

                cursor.execute("""
                    CREATE INDEX IF NOT EXISTS idx_training_created_at
                    ON public.training_images (created_at DESC)
                """)

                cursor.execute("""
                    CREATE INDEX IF NOT EXISTS idx_training_device
                    ON public.training_images (device)
                """)

                cursor.execute("""
                    CREATE INDEX IF NOT EXISTS idx_telemetry_created_at
                    ON public.telemetry (created_at DESC)
                """)

                cursor.execute("""
                    CREATE INDEX IF NOT EXISTS idx_telemetry_device
                    ON public.telemetry (device_id)
                """)

            db.commit()

        except Exception:
            db.rollback()
            raise

        finally:
            db.close()

        print(
            "Supabase PostgreSQL connected successfully.",
            flush=True,
        )

    def request_capture(self):
        with self.lock:
            self.capture_requested = True

        return {
            "ok": True,
            "message": "Capture request queued.",
        }

    def command(self, consume_capture=False):
        with self.lock:
            capture = self.capture_requested

            if consume_capture:
                self.capture_requested = False

            return {
                "ok": True,
                "capture_once": capture,
            }

    def classify(self, image):
        """Validate, classify, and save one camera image."""

        if not image or len(image) > MAX_IMAGE_BYTES:
            raise ValueError("Invalid image size.")

        try:
            with Image.open(BytesIO(image)) as capture:

                if capture.format != "JPEG":
                    raise ValueError("Expected a JPEG image.")

                if capture.width * capture.height > MAX_IMAGE_PIXELS:
                    raise ValueError(
                        "Image must not exceed 2 megapixels."
                    )

                capture.load()

        except Image.DecompressionBombError:
            raise ValueError("Image dimensions are too large.")

        if self.model:
            predicted_label, confidence = self.model.predict(image)
        else:
            predicted_label, confidence = "untrained", None

        accepted = (
            predicted_label in MATERIALS
            and confidence is not None
            and confidence >= MIN_CLASSIFICATION_CONFIDENCE
        )

        display_label = predicted_label if accepted else "uncertain"

        image_id = secrets.token_hex(12)
        stamp = now()

        image_dir = DATASET_DIR / "unlabeled"
        image_dir.mkdir(parents=True, exist_ok=True)

        image_path = image_dir / f"{image_id}.jpg"
        temporary_path = image_dir / f"{image_id}.tmp"

        try:
            temporary_path.write_bytes(image)
            temporary_path.replace(image_path)

            with self.connect_db() as db:
                with db.cursor() as cursor:
                    cursor.execute(
                        """
                        INSERT INTO public.training_images
                        (id, device, label, image_path, created_at)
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

        except Exception:
            image_path.unlink(missing_ok=True)
            temporary_path.unlink(missing_ok=True)
            raise

        frame = {
            "id": image_id,
            "label": display_label,
            "predicted_label": predicted_label,
            "confidence": confidence,
            "accepted": accepted,
            "at": stamp,
        }

        with self.lock:
            self.frame = (frame, image)

        return {
            "id": image_id,
            "label": display_label,
            "confidence": confidence,
            "accepted": accepted,
            "minimum_confidence": MIN_CLASSIFICATION_CONFIDENCE,
            "at": stamp,
        }

    def report(self, body):
        """Save sensor telemetry and classification results."""

        if body.get("device_id") != self.device:
            raise ValueError(
                f"Expected device_id {self.device}."
            )

        bins = bins_from(body.get("bins"))
        camera = body.get("camera")

        if camera not in ("Ready", "Unavailable"):
            raise ValueError("Invalid camera status.")

        event_id = body.get("result_id")
        outcome = body.get("outcome")
        stamp = now()

        with self.lock:
            with self.connect_db() as db:
                with db.cursor() as cursor:

                    if event_id is not None:

                        if (
                            not isinstance(event_id, str)
                            or len(event_id) != 24
                            or any(
                                c not in "0123456789abcdef"
                                for c in event_id
                            )
                            or not isinstance(outcome, str)
                            or outcome not in OUTCOMES
                        ):
                            raise ValueError(
                                "Invalid classification report."
                            )

                        frame = self.frame[0] if self.frame else {}

                        if (
                            frame.get("id") != event_id
                            or frame.get("predicted_label") not in MATERIALS
                        ):
                            raise ValueError(
                                "Unknown material result. Capture a new frame."
                            )

                        confidence = frame.get("confidence")

                        if (
                            confidence is None
                            or confidence < MIN_CLASSIFICATION_CONFIDENCE
                        ):
                            outcome = "low_confidence"

                        cursor.execute(
                            """
                            SELECT outcome
                            FROM public.sorting
                            WHERE id=%s AND device=%s
                            """,
                            (event_id, self.device),
                        )

                        existing = cursor.fetchone()

                        if existing and existing[0] != outcome:
                            raise ValueError(
                                "Classification outcome already recorded."
                            )

                        if not existing:
                            cursor.execute(
                                """
                                INSERT INTO public.sorting
                                (id, device, label, confidence,
                                 outcome, created_at)
                                VALUES (%s, %s, %s, %s, %s, %s)
                                """,
                                (
                                    event_id,
                                    self.device,
                                    frame["predicted_label"],
                                    confidence,
                                    outcome,
                                    stamp,
                                ),
                            )

                    cursor.execute(
                        """
                        INSERT INTO public.telemetry (
                            device_id,
                            paper_distance_cm,
                            plastic_distance_cm,
                            paper_fill_percent,
                            plastic_fill_percent,
                            device_status,
                            created_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            self.device,
                            bins["paper"]["distance_cm"],
                            bins["plastic"]["distance_cm"],
                            bins["paper"]["fill"],
                            bins["plastic"]["fill"],
                            "online",
                            stamp,
                        ),
                    )

                    counts = dict.fromkeys(MATERIALS, 0)

                    cursor.execute(
                        """
                        SELECT label, COUNT(*)
                        FROM public.sorting
                        WHERE device=%s AND outcome='classified'
                        GROUP BY label
                        """,
                        (self.device,),
                    )

                    counts.update(dict(cursor.fetchall()))

                    cursor.execute(
                        """
                        SELECT label, confidence, outcome, created_at
                        FROM public.sorting
                        WHERE device=%s
                        ORDER BY created_at DESC, id DESC
                        LIMIT 100
                        """,
                        (self.device,),
                    )

                    rows = cursor.fetchall()
                    activity = []

                    for label, confidence, result, recorded_at in rows:
                        status = (
                            OUTCOMES.get(result)
                            or LEGACY_OUTCOMES.get(result)
                            or result
                        )

                        activity.append({
                            "label": label,
                            "confidence": confidence,
                            "status": status,
                            "at": (
                                recorded_at.isoformat()
                                if recorded_at else None
                            ),
                        })

            for label, reading in bins.items():
                fill = reading["fill"]

                if fill is None:
                    continue

                if fill >= self.threshold and label not in self.full_bins:
                    self.full_bins.add(label)

                    self.alerts.insert(
                        0,
                        {
                            "id": secrets.token_hex(8),
                            "severity": "warning",
                            "title": f"{label.capitalize()} bin full",
                            "detail": f"Measured fill is {fill}%.",
                            "at": stamp,
                        },
                    )

                if fill < self.threshold:
                    self.full_bins.discard(label)

            self.alerts = self.alerts[:40]

            self.snapshot = {
                "device_id": self.device,
                "updated_at": stamp,
                "counts": counts,
                "bins": bins,
                "activity": activity,
                "components": {
                    "camera": camera,
                    "sensors": (
                        "Sampling"
                        if all(
                            b["fill"] is not None
                            and b["distance_cm"] is not None
                            for b in bins.values()
                        )
                        else "Check readings"
                    ),
                },
                "notifications": self.alerts.copy(),
            }

        return {"ok": True}

    def telemetry(self):
        """Return the latest dashboard data."""

        with self.lock:
            if self.snapshot is None:
                return None

            result = self.snapshot.copy()

            if self.frame:
                frame = self.frame[0]

                result["classification"] = {
                    "label": frame["label"],
                    "confidence": frame["confidence"],
                    "accepted": frame["accepted"],
                    "minimum_confidence": MIN_CLASSIFICATION_CONFIDENCE,
                    "at": frame["at"],
                    "image_url": (
                        f'/frames/latest.jpg?id={frame["id"]}'
                    ),
                }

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

    def body(self, limit, content_type):
        if self.headers.get_content_type() != content_type:
            raise ValueError(f"Expected {content_type}.")

        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Invalid Content-Length.")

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
                self.json(
                    404,
                    {"error": "Dashboard asset not found."},
                )
                return

            self.respond(200, file_path.read_bytes(), mime)

        elif url.path == "/api/health":
            self.json(
                200,
                {
                    "ok": True,
                    "model_loaded": station.model is not None,
                    "device_id": station.device,
                    "minimum_confidence": MIN_CLASSIFICATION_CONFIDENCE,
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
                self.json(
                    401,
                    {"error": "Invalid device token."},
                )
                return

            self.json(
                200,
                station.command(consume_capture=True),
            )

        elif url.path == "/frames/latest.jpg":
            frame_id = parse_qs(url.query).get("id", [None])[0]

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

            image_path = (
                DATASET_DIR / "unlabeled" / f"{frame_id}.jpg"
            )

            if not image_path.is_file():
                self.json(
                    404,
                    {"error": "Saved frame not found."},
                )
                return

            try:
                self.respond(
                    200,
                    image_path.read_bytes(),
                    "image/jpeg",
                )

            except OSError:
                self.json(
                    500,
                    {"error": "Unable to read saved frame."},
                )

        else:
            self.json(404, {"error": "Unknown route."})

    def do_POST(self):
        path = urlsplit(self.path).path
        station = self.server.station

        if path in (
            "/api/device/classify",
            "/api/device/report",
        ):
            if not self.valid_device_token(station):
                self.json(
                    401,
                    {"error": "Invalid device token."},
                )
                return

        if path == "/api/control/capture":
            if not self.valid_dashboard_origin():
                self.json(
                    403,
                    {
                        "error": (
                            "Same-origin dashboard request required."
                        )
                    },
                )
                return

        try:
            if path == "/api/device/classify":
                result = station.classify(
                    self.body(
                        MAX_IMAGE_BYTES,
                        "image/jpeg",
                    )
                )

            elif path == "/api/device/report":
                data = json.loads(
                    self.body(
                        32768,
                        "application/json",
                    )
                )

                if not isinstance(data, dict):
                    raise ValueError("Expected a JSON object.")

                result = station.report(data)

            elif path == "/api/control/capture":
                result = station.request_capture()

            elif path == "/api/test/telemetry":
                data = json.loads(
                    self.body(
                        32768,
                        "application/json",
                    )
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

        except psycopg.Error as error:
            print(
                f"Supabase database request error: {error}",
                flush=True,
            )

            self.json(
                503,
                {"error": "Database temporarily unavailable."},
            )
            return

        except Exception as error:
            print(
                f"Unexpected request error: {error}",
                flush=True,
            )

            self.json(
                500,
                {"error": "Internal server error."},
            )
            return

        self.json(200, result)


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
        help="Exact HTTPS site origin, if needed.",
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

        model_status = (
            "loaded"
            if station.model
            else "missing (image collection available)"
        )

        print(
            f"SortCycle on http://{args.host}:{server.server_port}/ "
            f"| model {model_status} "
            f"| minimum confidence "
            f"{MIN_CLASSIFICATION_CONFIDENCE:.0%}",
            flush=True,
        )

        try:
            server.serve_forever()

        except KeyboardInterrupt:
            print("\nSortCycle server stopped.", flush=True)


if __name__ == "__main__":
    main()
