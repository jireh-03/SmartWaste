
# SmartWaste: Bin Monitoring System

IoT-Based Waste Bin Fill-Level Monitoring Using ESP32-S3 and Ultrasonic Sensors

---

## About the Project

SmartWaste is an Internet of Things (IoT)-based bin monitoring system designed to monitor the fill levels of paper and plastic waste bins.

The system uses an ESP32-S3 microcontroller connected to two HC-SR04 ultrasonic sensors to measure the distance between each sensor and the waste inside its respective bin. The collected measurements are transmitted to a web-based dashboard through HTTP communication.

The dashboard displays the latest distance readings, estimated fill percentages, and bin statuses. Sensor data is also stored in a PostgreSQL database for monitoring and record management.

SmartWaste aims to improve waste management by providing an accessible and efficient way to monitor waste bin capacity.

## Objectives

- Monitor the fill levels of paper and plastic waste bins.
- Measure waste levels using ultrasonic sensors.
- Calculate the estimated fill percentage of each bin.
- Transmit sensor readings through HTTP communication.
- Store monitoring data in a database.
- Provide a web-based dashboard for monitoring bin conditions.
- Help users identify bins approaching full capacity.

## Features

- Dual Bin Monitoring – Monitors separate paper and plastic waste bins.
- Ultrasonic Distance Measurement – Measures the distance between each sensor and the waste surface.
- Fill-Level Calculation – Calculates the estimated bin capacity in percentage.
- Bin Status Monitoring – Displays the condition of each bin based on its fill level.
- Dashboard Monitoring – Displays the latest sensor readings and bin conditions.
- Database Integration – Stores sensor readings and monitoring records.
- Wireless Communication – Transmits data from the ESP32-S3 to the backend using HTTP over Wi-Fi.

## Technologies Used

| Category | Technology |
|---|---|
| Microcontroller | ESP32-S3 |
| Sensors | HC-SR04 Ultrasonic Sensors |
| Firmware | C++ |
| Development Environment | PlatformIO |
| Backend | Python |
| Frontend | HTML, CSS, JavaScript |
| Database | PostgreSQL (Render) |
| Communication Protocol | HTTP |
| Hosting Platform | Render |
| Version Control | Git and GitHub |

## Hardware Components

| Component | Quantity | Purpose |
|---|---:|---|
| ESP32-S3 Development Board | 1 | Main controller |
| HC-SR04 Ultrasonic Sensor | 2 | Measures bin fill levels |
| Paper Waste Bin | 1 | Holds paper waste |
| Plastic Waste Bin | 1 | Holds plastic waste |
| Jumper Wires | As needed | Electrical connections |
| Power Supply | 1 | Powers the system |

## How the System Works

1. The ESP32-S3 initializes both ultrasonic sensors.
2. Each sensor measures the distance between itself and the waste surface inside its respective bin.
3. The ESP32-S3 calculates the estimated fill percentage using the distance readings.
4. The device transmits sensor data to the Python backend through HTTP requests.
5. The backend receives and processes the submitted data.
6. The sensor readings are stored in the Render PostgreSQL database.
7. The web dashboard displays the latest measurements, fill percentages, and bin statuses.

## Fill-Level Calculation

The system uses the following formula:

```text
Fill Level (%) =
((Empty Distance - Measured Distance) /
(Empty Distance - Full Distance)) × 100
```

Default Sensor Configuration:

| Parameter | Value |
|---|---:|
| Empty Distance | 50 cm |
| Full Distance | 5 cm |
| Full Bin Threshold | 80% |

The calculated percentage represents the estimated occupied capacity of each bin.

## Installation and Setup

### Prerequisites

- Python
- Visual Studio Code
- PlatformIO IDE Extension
- Git
- ESP32-S3 Development Board
- HC-SR04 Ultrasonic Sensors

### 1. Clone the Repository

```bash
git clone https://github.com/kjan404/SmartWaste.git
cd SmartWaste
```

### 2. Create a Virtual Environment

```bash
python -m venv .venv
```

Activate the environment on Windows:

```powershell
.venv\Scripts\Activate.ps1
```

### 3. Install Dependencies

```bash
pip install -r requirements.txt
```

### 4. Configure Environment Variables

Create a `.env` file in the project root directory.

```env
DATABASE_URL=your_render_postgresql_database_url
```

Replace the example value with your actual Render PostgreSQL connection string.

Do not upload database credentials or private configuration files to GitHub.

### 5. Run the Backend

```bash
python server.py --host 0.0.0.0 --port 8000
```

Open the dashboard in your browser:

```text
http://localhost:8000/
```

### 6. Upload the ESP32-S3 Firmware

1. Open the firmware project in Visual Studio Code.
2. Configure the Wi-Fi credentials.
3. Set the backend URL.
4. Connect the ESP32-S3 board.
5. Select the correct COM port.
6. Build and upload the firmware using PlatformIO.

Ensure that the ESP32-S3 and backend can communicate over the network.

## Deployment

The system uses the following deployment setup:

| Component | Platform |
|---|---|
| Backend Hosting | Render |
| Database Hosting | Render PostgreSQL |
| Dashboard | Web Application hosted through Render |
| IoT Controller | ESP32-S3 |

The ESP32-S3 communicates with the deployed backend through HTTP requests, allowing sensor readings to be accessed through the online dashboard.

## Database

The system uses Render PostgreSQL to store bin monitoring data.

| Table | Description |
|---|---|
| telemetry | Stores sensor readings, measured distances, and bin fill-level information. |

## Security

- Store database credentials in environment variables.
- Exclude `.env` files from version control.
- Keep private configuration files out of public repositories.
- Use HTTPS for communication with the deployed backend.
- Never expose database connection strings or passwords publicly.

