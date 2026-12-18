
#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <math.h>
#include "config.h"

// =====================================
// SENSOR-ONLY CONFIGURATION
// =====================================

const unsigned long REPORT_INTERVAL = 3000;
const unsigned long WIFI_RETRY_INTERVAL = 12000;
const unsigned long ECHO_TIMEOUT = 25000;

// Insertion detection settings
const float INSERTION_THRESHOLD_CM = 1.0f;
const int REQUIRED_CONFIRMATIONS = 2;

struct BinConfig {
  int trigPin;
  int echoPin;
  float emptyCm;
  float fullCm;
};

struct Reading {
  float distanceCm;
  bool valid;
};

struct DetectionState {
  float referenceDistance;
  int confirmationCount;
  bool initialized;
};

BinConfig paper = {
  PAPER_TRIG,
  PAPER_ECHO,
  PAPER_EMPTY_CM,
  PAPER_FULL_CM
};

BinConfig plastic = {
  PLASTIC_TRIG,
  PLASTIC_ECHO,
  PLASTIC_EMPTY_CM,
  PLASTIC_FULL_CM
};

DetectionState paperDetection = {0.0f, 0, false};
DetectionState plasticDetection = {0.0f, 0, false};

unsigned long lastReport = 0;
unsigned long lastWiFiAttempt = 0;

// =====================================
// SENSOR INITIALIZATION
// =====================================

void initializeSensor(const BinConfig &bin) {
  pinMode(bin.trigPin, OUTPUT);
  pinMode(bin.echoPin, INPUT);
  digitalWrite(bin.trigPin, LOW);
}

void initializeSensors() {
  initializeSensor(paper);
  initializeSensor(plastic);

  Serial.println("Paper sensor initialized.");
  Serial.println("Plastic sensor initialized.");
}

// =====================================
// ULTRASONIC SENSOR READING
// =====================================

float readDistanceOnce(const BinConfig &bin) {
  digitalWrite(bin.trigPin, LOW);
  delayMicroseconds(3);

  digitalWrite(bin.trigPin, HIGH);
  delayMicroseconds(10);
  digitalWrite(bin.trigPin, LOW);

  unsigned long duration = pulseIn(
    bin.echoPin,
    HIGH,
    ECHO_TIMEOUT
  );

  if (duration == 0) {
    return -1.0f;
  }

  return duration * 0.01715f;
}

float medianOfThree(float a, float b, float c) {
  if (a > b) {
    float temp = a;
    a = b;
    b = temp;
  }

  if (b > c) {
    float temp = b;
    b = c;
    c = temp;
  }

  if (a > b) {
    float temp = a;
    a = b;
    b = temp;
  }

  return b;
}

Reading sampleSensor(const BinConfig &bin) {
  float readings[3];
  int validCount = 0;

  for (int i = 0; i < 3; i++) {
    float distance = readDistanceOnce(bin);

    if (
      distance >= 2.0f &&
      distance <= 400.0f &&
      distance <= bin.emptyCm + 10.0f
    ) {
      readings[validCount] = distance;
      validCount++;
    }

    delay(70);
  }

  if (validCount == 0) {
    return {0.0f, false};
  }

  float result;

  if (validCount == 1) {
    result = readings[0];
  } else if (validCount == 2) {
    result = (readings[0] + readings[1]) / 2.0f;
  } else {
    result = medianOfThree(
      readings[0],
      readings[1],
      readings[2]
    );
  }

  return {result, true};
}

// =====================================
// WASTE INSERTION DETECTION
// =====================================

bool detectInsertion(
  const Reading &reading,
  DetectionState &state,
  const char *binName
) {
  if (!reading.valid) {
    state.confirmationCount = 0;

    Serial.print(binName);
    Serial.println(": Invalid reading. Detection skipped.");

    return false;
  }

  // First valid reading establishes the baseline.
  if (!state.initialized) {
    state.referenceDistance = reading.distanceCm;
    state.confirmationCount = 0;
    state.initialized = true;

    Serial.print(binName);
    Serial.print(": Baseline established at ");
    Serial.print(state.referenceDistance, 2);
    Serial.println(" cm");

    return false;
  }

  float difference =
    state.referenceDistance - reading.distanceCm;

  Serial.print(binName);
  Serial.print(" | Baseline: ");
  Serial.print(state.referenceDistance, 2);

  Serial.print(" cm | Current: ");
  Serial.print(reading.distanceCm, 2);

  Serial.print(" cm | Difference: ");
  Serial.print(difference, 2);

  Serial.println(" cm");

  // Distance decreased: possible waste insertion.
  if (difference >= INSERTION_THRESHOLD_CM) {
    state.confirmationCount++;

    Serial.print(binName);
    Serial.print(": Possible insertion. Confirmation ");
    Serial.print(state.confirmationCount);
    Serial.print("/");
    Serial.println(REQUIRED_CONFIRMATIONS);

    if (state.confirmationCount >= REQUIRED_CONFIRMATIONS) {
      state.referenceDistance = reading.distanceCm;
      state.confirmationCount = 0;

      Serial.print("WASTE INSERTION DETECTED IN ");
      Serial.println(binName);

      return true;
    }
  }

  // Distance increased: possible removal or bin emptying.
  else if (difference <= -INSERTION_THRESHOLD_CM) {
    state.referenceDistance = reading.distanceCm;
    state.confirmationCount = 0;

    Serial.print(binName);
    Serial.println(": Bin contents may have been removed.");
  }

  // No significant change.
  else {
    state.confirmationCount = 0;

    Serial.print(binName);
    Serial.println(": No significant distance change.");
  }

  return false;
}

// =====================================
// WI-FI CONNECTION
// =====================================

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) {
    return;
  }

  unsigned long currentTime = millis();

  if (
    lastWiFiAttempt != 0 &&
    currentTime - lastWiFiAttempt < WIFI_RETRY_INTERVAL
  ) {
    return;
  }

  lastWiFiAttempt = currentTime;

  Serial.println("Connecting to Wi-Fi...");
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

// =====================================
// SEND SENSOR READINGS AND EVENTS
// =====================================

void sendReport(
  const Reading &paperReading,
  const Reading &plasticReading,
  bool paperEvent,
  bool plasticEvent
) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Report skipped: Wi-Fi disconnected.");
    return;
  }

  JsonDocument doc;

  doc["device_id"] = DEVICE_ID;

  JsonObject bins = doc["bins"].to<JsonObject>();

  JsonObject paperData = bins["paper"].to<JsonObject>();

  if (paperReading.valid) {
    paperData["distance_cm"] = paperReading.distanceCm;
  } else {
    paperData["distance_cm"] = nullptr;
  }

  JsonObject plasticData = bins["plastic"].to<JsonObject>();

  if (plasticReading.valid) {
    plasticData["distance_cm"] = plasticReading.distanceCm;
  } else {
    plasticData["distance_cm"] = nullptr;
  }

  // Insertion events
  JsonObject events = doc["events"].to<JsonObject>();

  events["paper"] = paperEvent;
  events["plastic"] = plasticEvent;

  String payload;
  serializeJson(doc, payload);

  String serverUrl = String(SERVER_URL);

  while (
    serverUrl.length() > 0 &&
    serverUrl.endsWith("/")
  ) {
    serverUrl.remove(serverUrl.length() - 1);
  }

  serverUrl += "/api/device/report";

  WiFiClient client;
  HTTPClient http;

  http.setTimeout(5000);

  if (!http.begin(client, serverUrl)) {
    Serial.println("Could not start HTTP connection.");
    return;
  }

  http.addHeader("Content-Type", "application/json");

  http.addHeader(
    "Authorization",
    String("Bearer ") + DEVICE_TOKEN
  );

  Serial.println("Sending sensor report...");

  Serial.print("Paper event being sent: ");
  Serial.println(paperEvent ? "TRUE" : "FALSE");

  Serial.print("Plastic event being sent: ");
  Serial.println(plasticEvent ? "TRUE" : "FALSE");

  int responseCode = http.POST(payload);

  Serial.print("Backend response: ");
  Serial.println(responseCode);

  if (responseCode > 0) {
    Serial.println(http.getString());
  } else {
    Serial.println("Failed to send sensor readings.");
  }

  http.end();
}

// =====================================
// SETUP
// =====================================

void setup() {
  Serial.begin(115200);
  delay(1000);

  Serial.println();
  Serial.println("================================");
  Serial.println("Paper and Plastic Bin Monitoring");
  Serial.println("Sensor-only firmware");
  Serial.println("Insertion detection enabled");
  Serial.println("Insertion threshold: 1.0 cm");
  Serial.println("Required confirmations: 2");
  Serial.println("================================");

  initializeSensors();

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  lastWiFiAttempt = millis();

  Serial.println("Connecting to Wi-Fi...");

  unsigned long startAttempt = millis();

  while (
    WiFi.status() != WL_CONNECTED &&
    millis() - startAttempt < 15000
  ) {
    delay(500);
    Serial.print(".");
  }

  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("Wi-Fi connected.");
    Serial.print("ESP32 IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("Wi-Fi not connected yet. Retrying automatically.");
  }

  lastReport = millis() - REPORT_INTERVAL;
}

// =====================================
// MAIN LOOP
// =====================================

void loop() {
  connectWiFi();

  unsigned long currentTime = millis();

  if (currentTime - lastReport >= REPORT_INTERVAL) {
    lastReport = currentTime;

    Serial.println();
    Serial.println("================================");
    Serial.println("READING BIN SENSORS");
    Serial.println("================================");

    Reading paperReading = sampleSensor(paper);
    Reading plasticReading = sampleSensor(plastic);

    // Display paper distance.
    Serial.print("Paper distance: ");

    if (paperReading.valid) {
      Serial.print(paperReading.distanceCm, 2);
      Serial.println(" cm");
    } else {
      Serial.println("Invalid reading");
    }

    // Display plastic distance.
    Serial.print("Plastic distance: ");

    if (plasticReading.valid) {
      Serial.print(plasticReading.distanceCm, 2);
      Serial.println(" cm");
    } else {
      Serial.println("Invalid reading");
    }

    // Detect insertion events independently.
    bool paperEvent = detectInsertion(
      paperReading,
      paperDetection,
      "PAPER"
    );

    bool plasticEvent = detectInsertion(
      plasticReading,
      plasticDetection,
      "PLASTIC"
    );

    Serial.println("--------------------------------");

    Serial.print("Paper insertion event: ");
    Serial.println(paperEvent ? "YES" : "NO");

    Serial.print("Plastic insertion event: ");
    Serial.println(plasticEvent ? "YES" : "NO");

    Serial.println("--------------------------------");

    // Send live readings and event flags.
    sendReport(
      paperReading,
      plasticReading,
      paperEvent,
      plasticEvent
    );
  }

  delay(10);
}
