
#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <driver/gpio.h>
#include <esp_camera.h>

#if __has_include("config.h")
#include "config.h"
#else
#include "config.example.h"
#endif

namespace {

constexpr unsigned REPORT_MS = 3000;
constexpr unsigned COMMAND_POLL_MS = 1500;
constexpr unsigned WIFI_RETRY_MS = 12000;

struct Bin {
  int trigger;
  int echo;
  float emptyCm;
  float fullCm;
};

const Bin paper{
  PAPER_TRIG, PAPER_ECHO,
  PAPER_EMPTY_CM, PAPER_FULL_CM
};

const Bin plastic{
  PLASTIC_TRIG, PLASTIC_ECHO,
  PLASTIC_EMPTY_CM, PLASTIC_FULL_CM
};

struct Reading {
  float distance;
  int fill;
  bool valid;
};

bool cameraReady = false;
bool sensorsReady = false;
bool captureRequested = false;
bool wifiWasConnected = false;
bool captureCommandWasActive = false;

String pendingReport;

unsigned lastReport = 0;
unsigned lastWiFiRetry = 0;
unsigned lastCommandPoll = 0;

// =====================================
// GPIO VALIDATION
// =====================================

bool claimPin(
  int pin,
  bool output,
  bool used[],
  bool optional = false
) {
  if (optional && pin == -1) return true;

  if (
    pin < 0 ||
    pin >= 49 ||
    !GPIO_IS_VALID_GPIO(pin) ||
    used[pin] ||
    (output && !GPIO_IS_VALID_OUTPUT_GPIO(pin))
  ) {
    Serial.printf(
      "Missing, invalid or conflicting GPIO %d. Check config.h.\n",
      pin
    );

    return false;
  }

  used[pin] = true;
  return true;
}

bool validPins() {
  bool used[49]{};

  if (ENABLE_CAMERA) {

    const int outputs[] = {
      CAM_XCLK,
      CAM_SIOD,
      CAM_SIOC
    };

    const int inputs[] = {
      CAM_D0,
      CAM_D1,
      CAM_D2,
      CAM_D3,
      CAM_D4,
      CAM_D5,
      CAM_D6,
      CAM_D7,
      CAM_VSYNC,
      CAM_HREF,
      CAM_PCLK
    };

    for (int pin : outputs) {
      if (!claimPin(pin, true, used)) {
        return false;
      }
    }

    for (int pin : inputs) {
      if (!claimPin(pin, false, used)) {
        return false;
      }
    }

    if (
      !claimPin(CAM_PWDN, true, used, true) ||
      !claimPin(CAM_RESET, true, used, true)
    ) {
      return false;
    }
  }

  if (ENABLE_SENSORS) {

    if (
      !claimPin(paper.trigger, true, used) ||
      !claimPin(paper.echo, false, used) ||
      !claimPin(plastic.trigger, true, used) ||
      !claimPin(plastic.echo, false, used)
    ) {
      return false;
    }
  }

  return true;
}

// =====================================
// CAMERA INITIALIZATION
// =====================================

bool startCamera() {
  camera_config_t config{};

  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer = LEDC_TIMER_0;

  config.pin_d0 = CAM_D0;
  config.pin_d1 = CAM_D1;
  config.pin_d2 = CAM_D2;
  config.pin_d3 = CAM_D3;
  config.pin_d4 = CAM_D4;
  config.pin_d5 = CAM_D5;
  config.pin_d6 = CAM_D6;
  config.pin_d7 = CAM_D7;

  config.pin_xclk = CAM_XCLK;
  config.pin_pclk = CAM_PCLK;
  config.pin_vsync = CAM_VSYNC;
  config.pin_href = CAM_HREF;

  config.pin_sccb_sda = CAM_SIOD;
  config.pin_sccb_scl = CAM_SIOC;

  config.pin_pwdn = CAM_PWDN;
  config.pin_reset = CAM_RESET;

  // Previously successful camera clock setting.
  config.xclk_freq_hz = 10000000;

  config.pixel_format = PIXFORMAT_JPEG;
  config.frame_size = FRAMESIZE_QVGA;
  config.jpeg_quality = 13;
  config.fb_count = 1;
  config.fb_location = CAMERA_FB_IN_DRAM;
  config.grab_mode = CAMERA_GRAB_WHEN_EMPTY;

  const esp_err_t status = esp_camera_init(&config);

  if (status != ESP_OK) {

    Serial.printf(
      "Camera initialization FAILED: %s (0x%x)\n",
      esp_err_to_name(status),
      static_cast<unsigned>(status)
    );

    return false;
  }

  Serial.println("Camera initialization SUCCESS!");

  return true;
}

// =====================================
// ULTRASONIC SENSOR READING
// =====================================

Reading sample(const Bin &bin) {

  if (
    !sensorsReady ||
    bin.emptyCm <= bin.fullCm ||
    bin.fullCm < 2.0f
  ) {
    return {0, 0, false};
  }

  float readings[3]{};
  int valid = 0;

  for (int i = 0; i < 3; ++i) {

    digitalWrite(bin.trigger, LOW);
    delayMicroseconds(3);

    digitalWrite(bin.trigger, HIGH);
    delayMicroseconds(10);

    digitalWrite(bin.trigger, LOW);

    const unsigned long echo =
      pulseIn(bin.echo, HIGH, 25000);

    const float cm = echo * 0.01715f;

    if (
      echo &&
      cm >= 2.0f &&
      cm <= 400.0f &&
      cm <= bin.emptyCm + 10.0f
    ) {

      int pos = valid++;

      while (
        pos > 0 &&
        readings[pos - 1] > cm
      ) {
        readings[pos] = readings[pos - 1];
        --pos;
      }

      readings[pos] = cm;
    }

    delay(60);
  }

  if (valid < 2) {
    return {0, 0, false};
  }

  const float cm =
    valid == 3
      ? readings[1]
      : (readings[0] + readings[1]) / 2;

  const int fill = constrain(
    lroundf(
      100 * (bin.emptyCm - cm) /
      (bin.emptyCm - bin.fullCm)
    ),
    0L,
    100L
  );

  return {cm, fill, true};
}

// =====================================
// HTTP POST
// =====================================

int post(
  const char *path,
  const char *mime,
  uint8_t *data,
  size_t size,
  String &body
) {

  if (WiFi.status() != WL_CONNECTED) {

    Serial.printf(
      "POST skipped: Wi-Fi status=%d\n",
      WiFi.status()
    );

    return -1;
  }

  WiFiClient client;
  HTTPClient http;

  String url = String(SERVER_URL) + path;

  if (!http.begin(client, url)) {

    Serial.printf(
      "HTTP begin failed: %s\n",
      url.c_str()
    );

    return -1;
  }

  http.setConnectTimeout(5000);
  http.setTimeout(5000);

  http.addHeader("Content-Type", mime);

  http.addHeader(
    "Authorization",
    String("Bearer ") + DEVICE_TOKEN
  );

  const int code = http.POST(data, size);

  if (code > 0) {
    body = http.getString();
  }

  if (code != 200) {

    Serial.printf(
      "%s -> %d (%s) %s\n",
      path,
      code,
      http.errorToString(code).c_str(),
      body.c_str()
    );

  } else {

    Serial.printf(
      "%s -> %d %s\n",
      path,
      code,
      body.c_str()
    );
  }

  http.end();

  return code;
}

// =====================================
// GET ONE-TIME CAPTURE COMMAND
// =====================================

void pollCommand() {

  if (WiFi.status() != WL_CONNECTED) {
    return;
  }

  WiFiClient client;
  HTTPClient http;

  String url =
    String(SERVER_URL) + "/api/device/command";

  if (!http.begin(client, url)) {

    Serial.println(
      "Command request: HTTP begin failed."
    );

    return;
  }

  http.setConnectTimeout(3000);
  http.setTimeout(3000);

  http.addHeader(
    "Authorization",
    String("Bearer ") + DEVICE_TOKEN
  );

  const int code = http.GET();

  if (code != 200) {

    Serial.printf(
      "Command request failed: HTTP %d (%s)\n",
      code,
      http.errorToString(code).c_str()
    );

    http.end();
    return;
  }

  String response = http.getString();

  http.end();

  JsonDocument command;

  if (deserializeJson(command, response)) {

    Serial.println(
      "Could not parse server command."
    );

    return;
  }

  // Only use the dashboard's one-time capture command.
  // Automatic scanning is intentionally disabled.

  const bool requested =
    command["capture_once"].is<bool>() &&
    command["capture_once"].as<bool>();

  // Detect a new request instead of repeatedly capturing
  // while the server returns the same true value.
  if (requested && !captureCommandWasActive) {

    captureRequested = true;

    Serial.println(
      "DASHBOARD COMMAND: ONE-TIME CAPTURE REQUESTED"
    );
  }

  captureCommandWasActive = requested;
}

// =====================================
// BUILD SENSOR REPORT
// =====================================

void writeReading(
  JsonObject dest,
  const Reading &reading
) {

  if (reading.valid) {

    dest["fill"] = reading.fill;

    dest["distance_cm"] =
      roundf(reading.distance * 10) / 10;

  } else {

    dest["fill"] = nullptr;
    dest["distance_cm"] = nullptr;
  }
}

void queueReport(
  const Reading &paperReading,
  const Reading &plasticReading,
  const String &id = "",
  const char *outcome = nullptr
) {

  JsonDocument report;

  report["device_id"] = DEVICE_ID;

  report["camera"] =
    cameraReady ? "Ready" : "Unavailable";

  // No physical sorting gate is installed.
  // Retained for compatibility with the previous report shape.
  report["gate"] = "Disabled";

  JsonObject bins =
    report["bins"].to<JsonObject>();

  writeReading(
    bins["paper"].to<JsonObject>(),
    paperReading
  );

  writeReading(
    bins["plastic"].to<JsonObject>(),
    plasticReading
  );

  if (id.length() && outcome) {

    report["result_id"] = id;
    report["outcome"] = outcome;
  }

  pendingReport = "";

  serializeJson(report, pendingReport);
}

// =====================================
// SEND SENSOR REPORT
// =====================================

void flushReport() {

  if (!pendingReport.length()) {
    return;
  }

  String response;

  const int code = post(
    "/api/device/report",
    "application/json",

    reinterpret_cast<uint8_t *>(
      const_cast<char *>(pendingReport.c_str())
    ),

    pendingReport.length(),
    response
  );

  if (code == 200) {

    pendingReport = "";

  } else if (code == 400) {

    Serial.println(
      "Backend rejected the report. Review its error."
    );

    pendingReport = "";
  }
}

// =====================================
// DASHBOARD-REQUESTED IMAGE CAPTURE
// =====================================

void captureAndClassify() {

  if (
    !cameraReady ||
    WiFi.status() != WL_CONNECTED ||
    pendingReport.length()
  ) {

    Serial.println(
      "Capture skipped: camera, Wi-Fi or pending report unavailable."
    );

    return;
  }

  Serial.println("Capturing image...");

  // Discard a potentially old camera frame.
  if (camera_fb_t *queued = esp_camera_fb_get()) {
    esp_camera_fb_return(queued);
  }

  camera_fb_t *frame = esp_camera_fb_get();

  if (!frame) {

    Serial.println("Capture failed.");

    return;
  }

  Serial.printf(
    "Captured JPEG size: %u bytes\n",
    frame->len
  );

  String response;

  const int code = post(
    "/api/device/classify",
    "image/jpeg",
    frame->buf,
    frame->len,
    response
  );

  esp_camera_fb_return(frame);

  if (code != 200) {

    Serial.println(
      "Image classification request failed."
    );

    return;
  }

  JsonDocument decision;

  if (deserializeJson(decision, response)) {

    Serial.println(
      "Could not parse classification response."
    );

    return;
  }

  const String label =
    decision["label"] | "";

  const String id =
    decision["id"] | "";

  if (label == "untrained" && id.length()) {

    Serial.printf(
      "Image collected: %s/frames/latest.jpg?id=%s\n",
      SERVER_URL,
      id.c_str()
    );

    return;
  }

  const float confidence =
    decision["confidence"] | -1.0f;

  if (
    (label != "empty" &&
     label != "paper" &&
     label != "plastic") ||
    !id.length() ||
    !isfinite(confidence) ||
    confidence < 0 ||
    confidence > 1
  ) {

    Serial.println(
      "Invalid classification response."
    );

    return;
  }

  Serial.printf(
    "Prediction: %s (%.1f%%)\n",
    label.c_str(),
    confidence * 100
  );

  // No object sorting or physical movement occurs.
  // The camera only classifies the captured image.

  if (label == "empty") {

    Serial.println(
      "No paper or plastic detected."
    );

    return;
  }

  // Read both bins after classification.
  const Reading paperReading = sample(paper);
  const Reading plasticReading = sample(plastic);

  const Reading &target =
    label == "paper"
      ? paperReading
      : plasticReading;

  const char *outcome;

  if (confidence < ITEM_CONFIDENCE) {

    outcome = "low_confidence";

  } else if (!target.valid) {

    outcome = "invalid_distance";

  } else if (target.fill >= FULL_PERCENT) {

    outcome = "full";

  } else {

    outcome = "classified";
  }

  Serial.printf(
    "Classification outcome: %s\n",
    outcome
  );

  queueReport(
    paperReading,
    plasticReading,
    id,
    outcome
  );

  flushReport();

  lastReport = millis();
}

}  // namespace

// =====================================
// SETUP
// =====================================

void setup() {

  Serial.begin(115200);

  Serial.println();

  Serial.println(
    "================================"
  );

  Serial.println(
    "       SMARTWASTE STARTING      "
  );

  Serial.println(
    "================================"
  );

  if (validPins()) {

    // Initialize both ultrasonic sensors.
    if (ENABLE_SENSORS) {

      pinMode(PAPER_TRIG, OUTPUT);
      pinMode(PAPER_ECHO, INPUT);

      pinMode(PLASTIC_TRIG, OUTPUT);
      pinMode(PLASTIC_ECHO, INPUT);

      digitalWrite(PAPER_TRIG, LOW);
      digitalWrite(PLASTIC_TRIG, LOW);

      sensorsReady = true;

      Serial.println(
        "Paper ultrasonic sensor initialized."
      );

      Serial.println(
        "Plastic ultrasonic sensor initialized."
      );
    }

    // Initialize camera.
    if (ENABLE_CAMERA) {

      cameraReady = startCamera();
    }

  } else {

    Serial.println(
      "GPIO validation failed. Check config.h."
    );
  }

  // =====================================
  // WI-FI CONNECTION
  // =====================================

  Serial.println();
  Serial.println("Connecting to Wi-Fi...");

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);

  WiFi.begin(
    WIFI_SSID,
    WIFI_PASSWORD
  );

  Serial.print("Waiting for connection");

  const unsigned long startAttempt = millis();

  while (
    WiFi.status() != WL_CONNECTED &&
    millis() - startAttempt < 15000
  ) {

    Serial.print(".");
    delay(500);
  }

  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {

    Serial.println(
      "=============================="
    );

    Serial.println("Wi-Fi CONNECTED!");

    Serial.print("ESP32 IP Address: ");
    Serial.println(WiFi.localIP());

    Serial.println(
      "=============================="
    );

  } else {

    Serial.println(
      "Wi-Fi connection failed!"
    );

    Serial.println(
      "Will retry automatically."
    );
  }

  Serial.println();
  Serial.println("SmartWaste ready.");

  Serial.println(
    "Camera operates only when requested by dashboard."
  );

  Serial.println(
    "Automatic camera scanning: DISABLED."
  );

  Serial.println(
    "Ultrasonic monitoring: ENABLED when configured."
  );

  Serial.println(
    "Use the dashboard Capture Image button."
  );
}

// =====================================
// MAIN LOOP
// =====================================

void loop() {

  const unsigned tick = millis();

  // =====================================
  // WI-FI DISCONNECTION HANDLING
  // =====================================

  if (WiFi.status() != WL_CONNECTED) {

    if (wifiWasConnected) {

      Serial.println(
        "Wi-Fi disconnected. Waiting for reconnection."
      );

      wifiWasConnected = false;
      captureRequested = false;
      captureCommandWasActive = false;
    }

    if (tick - lastWiFiRetry >= WIFI_RETRY_MS) {

      lastWiFiRetry = tick;

      Serial.println(
        "Attempting Wi-Fi reconnection..."
      );

      WiFi.reconnect();
    }

    delay(20);

    return;
  }

  // =====================================
  // WI-FI CONNECTION RESTORED
  // =====================================

  if (!wifiWasConnected) {

    wifiWasConnected = true;

    lastReport = 0;
    lastCommandPoll = 0;

    captureCommandWasActive = false;

    Serial.println(
      "=============================="
    );

    Serial.println("WI-FI CONNECTED!");

    Serial.print("ESP32 IP: ");
    Serial.println(WiFi.localIP());

    Serial.println(
      "Waiting for dashboard capture command..."
    );

    Serial.println(
      "=============================="
    );
  }

  // =====================================
  // CHECK DASHBOARD COMMAND
  // =====================================

  if (
    tick - lastCommandPoll >= COMMAND_POLL_MS
  ) {

    lastCommandPoll = tick;

    pollCommand();
  }

  // =====================================
  // CONTINUOUS SENSOR TELEMETRY
  // =====================================

  if (
    tick - lastReport >= REPORT_MS
  ) {

    lastReport = tick;

    if (!pendingReport.length()) {

      const Reading paperReading =
        sample(paper);

      const Reading plasticReading =
        sample(plastic);

      queueReport(
        paperReading,
        plasticReading
      );
    }

    flushReport();
  }

  // =====================================
  // DASHBOARD ONE-TIME IMAGE CAPTURE
  // =====================================

  if (captureRequested) {

    captureRequested = false;

    Serial.println(
      "Dashboard requested one-time capture."
    );

    captureAndClassify();
  }

  // No automatic camera scanning here.

  delay(10);
}
