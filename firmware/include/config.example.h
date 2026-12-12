#pragma once

// Copy this to config.h. Keep config.h private.
constexpr char WIFI_SSID[] = "YOUR_WIFI_NAME";
constexpr char WIFI_PASSWORD[] = "YOUR_WIFI_PASSWORD";
#define SERVER_URL "http://YOUR_SERVER_IP:8000"
constexpr char DEVICE_ID[] = "esp32-s3-cam-01";
constexpr char DEVICE_TOKEN[] = "YOUR_DEVICE_TOKEN";

constexpr bool ENABLE_CAMERA = true;
constexpr bool ENABLE_SENSORS = true;
constexpr bool ENABLE_SERVO = true;

// LAFVIN ESP32-S3 camera configuration
constexpr int CAM_XCLK = 15;
constexpr int CAM_SIOD = 4;
constexpr int CAM_SIOC = 5;

constexpr int CAM_D0 = 11;
constexpr int CAM_D1 = 9;
constexpr int CAM_D2 = 8;
constexpr int CAM_D3 = 10;
constexpr int CAM_D4 = 12;
constexpr int CAM_D5 = 18;
constexpr int CAM_D6 = 17;
constexpr int CAM_D7 = 16;

constexpr int CAM_VSYNC = 6;
constexpr int CAM_HREF = 7;
constexpr int CAM_PCLK = 13;

constexpr int CAM_PWDN = -1;
constexpr int CAM_RESET = -1;

// Hardware pins — not yet verified; keep these features disabled.
constexpr int PAPER_TRIG = 41;
constexpr int PAPER_ECHO = 42;
constexpr int PLASTIC_TRIG = 1;
constexpr int PLASTIC_ECHO = 2;
constexpr int SERVO_PIN = 21;

// Initial bin distance settings (calibrate after installation).
constexpr float PAPER_EMPTY_CM = 50.0;
constexpr float PAPER_FULL_CM = 5.0;
constexpr float PLASTIC_EMPTY_CM = 50.0;
constexpr float PLASTIC_FULL_CM = 5.0;

// Initial classification and fill-level thresholds.
constexpr int FULL_PERCENT = 80;
constexpr float ITEM_CONFIDENCE = 0.80;
constexpr float EMPTY_CONFIDENCE = 0.90;

// Initial servo timing values; servo remains disabled.
constexpr int SERVO_NEUTRAL_US = 1500;
constexpr int SERVO_PAPER_US = 1250;
constexpr int SERVO_PLASTIC_US = 1750;
constexpr unsigned SORT_HOLD_MS = 700;
