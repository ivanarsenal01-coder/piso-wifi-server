const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const fs = require("fs");
const path = require("path");

const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");

dotenv.config();

const app = express();

app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 5000;
const API_KEY = process.env.API_KEY || "";

const serviceAccountPath = path.resolve(
  __dirname,
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
    "../client/.secrets/serviceAccountKey.json"
);

if (!fs.existsSync(serviceAccountPath)) {
  console.error("Firebase service account file not found:");
  console.error(serviceAccountPath);
  process.exit(1);
}

const serviceAccount = require(serviceAccountPath);

initializeApp({
  credential: cert(serviceAccount),
});

const db = getFirestore();

function requireApiKey(req, res, next) {
  if (!API_KEY) {
    return next();
  }

  const requestApiKey = req.headers["x-api-key"];

  if (requestApiKey !== API_KEY) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized request.",
    });
  }

  return next();
}

function generateIpAddress() {
  const random = Math.floor(Math.random() * 200) + 20;
  return `192.168.88.${random}`;
}

function generateMacAddress() {
  return (
    "AA:BB:CC:" +
    Math.floor(Math.random() * 16777215)
      .toString(16)
      .padStart(6, "0")
      .match(/.{1,2}/g)
      .join(":")
      .toUpperCase()
  );
}

async function getPricing() {
  const pricingSnap = await db.collection("pricing").doc("default").get();

  if (!pricingSnap.exists) {
    return {
      coin1Minutes: 10,
      coin5Minutes: 60,
      coin10Minutes: 150,
      isActive: true,
    };
  }

  return pricingSnap.data();
}

function getMinutesByAmount(amount, pricing) {
  if (amount === 1) return Number(pricing.coin1Minutes || 0);
  if (amount === 5) return Number(pricing.coin5Minutes || 0);
  if (amount === 10) return Number(pricing.coin10Minutes || 0);

  return 0;
}

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "Piso WiFi backend server is running.",
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    status: "online",
    serverTime: new Date().toISOString(),
  });
});

app.post("/api/coin/insert", requireApiKey, async (req, res) => {
  try {
    const amount = Number(req.body.amount || 0);
    const deviceName = req.body.deviceName || "Customer Device";
    const macAddress = req.body.macAddress || generateMacAddress();
    const ipAddress = req.body.ipAddress || generateIpAddress();

    if (![1, 5, 10].includes(amount)) {
      return res.status(400).json({
        success: false,
        message: "Invalid coin amount. Allowed amounts: 1, 5, 10.",
      });
    }

    const pricing = await getPricing();

    if (!pricing.isActive) {
      return res.status(400).json({
        success: false,
        message: "Pricing is currently inactive.",
      });
    }

    const minutes = getMinutesByAmount(amount, pricing);

    if (minutes <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid package minutes.",
      });
    }

    const durationSeconds = minutes * 60;
    const expiresAt = new Date(Date.now() + durationSeconds * 1000);

    const userRef = db.collection("users").doc();
    const transactionRef = db.collection("transactions").doc();
    const dashboardRef = db.collection("dashboard").doc("summary");
    const esp32Ref = db.collection("devices").doc("esp32-main");

    const batch = db.batch();

    batch.set(userRef, {
      name: "Guest User",
      macAddress,
      ipAddress,
      deviceName,
      packageName: `PHP ${amount} / ${minutes} mins`,
      amountPaid: amount,
      timeAdded: minutes,
      remainingSeconds: durationSeconds,
      remainingMinutes: minutes,
      status: "active",
      startedAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromDate(expiresAt),
      lastSeen: FieldValue.serverTimestamp(),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    batch.set(transactionRef, {
      user: "Guest User",
      macAddress,
      amount,
      coinsInserted: 1,
      timeAdded: minutes,
      status: "completed",
      source: "backend-api",
      createdAt: FieldValue.serverTimestamp(),
    });

    batch.set(
      dashboardRef,
      {
        todayIncome: FieldValue.increment(amount),
        coinsToday: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    batch.set(
      esp32Ref,
      {
        name: "ESP32 Coin Controller",
        type: "esp32",
        status: "online",
        lastCoin: amount,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    await batch.commit();

    return res.json({
      success: true,
      message: "Coin inserted successfully.",
      data: {
        amount,
        minutes,
        macAddress,
        ipAddress,
        userId: userRef.id,
        transactionId: transactionRef.id,
      },
    });
  } catch (error) {
    console.error("Coin insert error:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Server error.",
    });
  }
});

app.listen(PORT, () => {
  console.log(`Piso WiFi backend server running on http://localhost:${PORT}`);
});