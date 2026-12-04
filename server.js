
const express = require("express");
const helmet = require("helmet");
const path = require("path");
const admin = require("firebase-admin");

const app = express();
const PORT = process.env.PORT || 10000;
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "").toLowerCase();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json());

// Firebase Admin setup
if (
  !process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
  !ADMIN_EMAIL
) {
  throw new Error(
    "FIREBASE_SERVICE_ACCOUNT_JSON অথবা ADMIN_EMAIL সেট করা নেই"
  );
}

const serviceAccount = JSON.parse(
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON
);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

// মূল পরানপুর গেম
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// স্বাস্থ্য পরীক্ষা
app.get("/health", (req, res) => {
  res.json({
    ok: true,
    service: "Poranpur",
    status: "running"
  });
});

// অ্যাডমিন প্যানেল
app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

// Admin authentication
async function requireAdmin(req, res, next) {
  try {
    const header = req.headers.authorization || "";

    if (!header.startsWith("Bearer ")) {
      return res.status(401).json({
        error: "লগইন করুন।"
      });
    }

    const user = await admin.auth().verifyIdToken(
      header.slice(7)
    );

    if (
      !user.email ||
      user.email.toLowerCase() !== ADMIN_EMAIL
    ) {
      return res.status(403).json({
        error: "আপনার অ্যাডমিন অনুমতি নেই।"
      });
    }

    req.adminUser = user;
    next();

  } catch (error) {
    console.error("ADMIN AUTH ERROR:", error.message);

    return res.status(401).json({
      error: "লগইন যাচাই হয়নি।"
    });
  }
}

// Pending payment requests
app.get(
  "/api/admin/requests",
  requireAdmin,
  async (req, res) => {
    try {
      const snap = await db
        .collection("paymentRequests")
        .where("status", "==", "pending")
        .limit(100)
        .get();

      const requests = snap.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));

      res.json({ requests });

    } catch (error) {
      console.error("FIRESTORE ERROR:", error.message);

      res.status(500).json({
        error: "রিকোয়েস্ট লোড হয়নি।"
      });
    }
  }
);

// Approve payment request
app.post(
  "/api/admin/requests/:id/approve",
  requireAdmin,
  async (req, res) => {
    try {
      await db.runTransaction(async tx => {
        const ref = db
          .collection("paymentRequests")
          .doc(req.params.id);

        const snap = await tx.get(ref);

        if (!snap.exists) {
          throw new Error("রিকোয়েস্ট নেই।");
        }

        const data = snap.data();

        if (data.status !== "pending") {
          throw new Error("রিকোয়েস্ট আগেই প্রসেস হয়েছে।");
        }

        const amount = data.amount;

        if (
          !Number.isInteger(amount) ||
          amount < 1 ||
          amount > 100000
        ) {
          throw new Error("টাকার পরিমাণ সঠিক নয়।");
        }

        const trxKey = String(data.trxId || "")
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]/g, "");

        if (!trxKey) {
          throw new Error("Transaction ID সঠিক নয়।");
        }

        const usedRef = db
          .collection("usedTransactions")
          .doc(trxKey);

        const usedSnap = await tx.get(usedRef);

        if (usedSnap.exists) {
          throw new Error(
            "এই Transaction ID আগে ব্যবহার হয়েছে।"
          );
        }

        const userRef = db
          .collection("users")
          .doc(data.uid);

        const userSnap = await tx.get(userRef);

        if (!userSnap.exists) {
          throw new Error("ব্যবহারকারী পাওয়া যায়নি।");
        }

        tx.update(userRef, {
          balance: admin.firestore.FieldValue.increment(amount)
        });

        tx.update(ref, {
          status: "approved",
          reviewedAt:
            admin.firestore.FieldValue.serverTimestamp(),
          reviewedBy: req.adminUser.uid
        });

        tx.create(usedRef, {
          requestId: req.params.id,
          createdAt:
            admin.firestore.FieldValue.serverTimestamp()
        });
      });

      res.json({
        ok: true,
        message: "অনুমোদন সফল হয়েছে।"
      });

    } catch (error) {
      console.error("APPROVE ERROR:", error.message);

      res.status(400).json({
        error: error.message
      });
    }
  }
);

// Reject payment request
app.post(
  "/api/admin/requests/:id/reject",
  requireAdmin,
  async (req, res) => {
    try {
      const ref = db
        .collection("paymentRequests")
        .doc(req.params.id);

      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);

        if (
          !snap.exists ||
          snap.data().status !== "pending"
        ) {
          throw new Error(
            "রিকোয়েস্ট পাওয়া যায়নি বা আগেই প্রসেস হয়েছে।"
          );
        }

        tx.update(ref, {
          status: "rejected",
          reviewedAt:
            admin.firestore.FieldValue.serverTimestamp(),
          reviewedBy: req.adminUser.uid
        });
      });

      res.json({
        ok: true,
        message: "রিকোয়েস্ট বাতিল হয়েছে।"
      });

    } catch (error) {
      console.error("REJECT ERROR:", error.message);

      res.status(400).json({
        error: error.message
      });
    }
  }
);

// 404 handler
app.use((req, res) => {
  res.status(404).send("পৃষ্ঠা পাওয়া যায়নি।");
});

// Start server
app.listen(PORT, "0.0.0.0", () => {
  console.log(
    "Poranpur server running on port " + PORT
  );
});
