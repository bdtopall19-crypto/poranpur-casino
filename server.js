
const express = require("express");
const helmet = require("helmet");
const path = require("path");
const admin = require("firebase-admin");

const app = express();
const PORT = process.env.PORT || 10000;
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "").toLowerCase();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "20kb" }));

if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON || !ADMIN_EMAIL) {
  throw new Error("Render Environment Variables সেট করা নেই");
}

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

app.get("/health", (req, res) => {
  res.json({ ok: true, service: "Poranpur", status: "running" });
});

async function requireAdmin(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    if (!header.startsWith("Bearer ")) {
      return res.status(401).json({ error: "লগইন করুন।" });
    }

    const user = await admin.auth().verifyIdToken(header.slice(7));

    if (!user.email || user.email.toLowerCase() !== ADMIN_EMAIL) {
      return res.status(403).json({ error: "অ্যাডমিন অনুমতি নেই।" });
    }

    req.adminUser = user;
    next();
  } catch (error) {
    res.status(401).json({ error: "লগইন যাচাই করা যায়নি।" });
  }
}

// PAYMENT REQUESTS
app.get("/api/admin/requests", requireAdmin, async (req, res) => {
  try {
    const snap = await db.collection("paymentRequests")
      .where("status", "==", "pending")
      .limit(100).get();

    res.json({
      requests: snap.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }))
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "রিকোয়েস্ট লোড হয়নি।" });
  }
});

// APPROVE PAYMENT
app.post("/api/admin/requests/:id/approve", requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;

    if (!/^[a-zA-Z0-9_-]{1,150}$/.test(id)) {
      return res.status(400).json({ error: "রিকোয়েস্ট আইডি ভুল।" });
    }

    await db.runTransaction(async tx => {
      const requestRef = db.collection("paymentRequests").doc(id);
      const requestSnap = await tx.get(requestRef);

      if (!requestSnap.exists) throw new Error("রিকোয়েস্ট পাওয়া যায়নি।");

      const data = requestSnap.data();

      if (data.status !== "pending") {
        throw new Error("রিকোয়েস্ট আগেই প্রসেস হয়েছে।");
      }

      const amount = Number(data.amount);
      if (!Number.isInteger(amount) || amount < 1 || amount > 100000) {
        throw new Error("পরিমাণ সঠিক নয়।");
      }

      const uid = data.uid || data.userId;
      if (!uid || typeof uid !== "string") {
        throw new Error("ব্যবহারকারীর UID পাওয়া যায়নি।");
      }

      const trxId = String(data.trxId || data.transactionId || "").trim();
      if (!trxId) throw new Error("Transaction ID নেই।");

      const trxKey = Buffer.from(trxId.toLowerCase())
        .toString("hex").slice(0, 200);

      const usedRef = db.collection("usedTransactions").doc(trxKey);
      const usedSnap = await tx.get(usedRef);

      if (usedSnap.exists) {
        throw new Error("এই Transaction ID আগে ব্যবহার হয়েছে।");
      }

      const userRef = db.collection("users").doc(uid);
      const userSnap = await tx.get(userRef);

      if (!userSnap.exists) throw new Error("ব্যবহারকারী পাওয়া যায়নি।");

      tx.update(userRef, {
        virtualBalance: admin.firestore.FieldValue.increment(amount)
      });

      tx.update(requestRef, {
        status: "approved",
        reviewedAt: admin.firestore.FieldValue.serverTimestamp(),
        reviewedBy: req.adminUser.uid
      });

      tx.create(usedRef, {
        requestId: id,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    });

    res.json({ ok: true, message: "অনুমোদন সফল হয়েছে।" });
  } catch (error) {
    console.error("APPROVE:", error);
    res.status(400).json({ error: error.message });
  }
});

// REJECT PAYMENT
app.post("/api/admin/requests/:id/reject", requireAdmin, async (req, res) => {
  try {
    const ref = db.collection("paymentRequests").doc(req.params.id);

    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);

      if (!snap.exists || snap.data().status !== "pending") {
        throw new Error("রিকোয়েস্ট পাওয়া যায়নি বা আগেই প্রসেস হয়েছে।");
      }

      tx.update(ref, {
        status: "rejected",
        reviewedAt: admin.firestore.FieldValue.serverTimestamp(),
        reviewedBy: req.adminUser.uid
      });
    });

    res.json({ ok: true, message: "রিকোয়েস্ট বাতিল হয়েছে।" });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// GAME INPUT VALIDATION
function cleanGameInput(body) {
  const name = String(body.name || "").trim().slice(0, 60);
  const icon = String(body.icon || "🎮").trim().slice(0, 8);
  const description = String(body.description || "").trim().slice(0, 140);
  const url = String(body.url || "").trim();

  if (!name) throw new Error("গেমের নাম লিখুন।");

  if (url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (_) {
      throw new Error("গেম URL সঠিক নয়।");
    }

    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("শুধু http/https URL ব্যবহার করুন।");
    }
  }

  return {
    name,
    icon,
    description,
    url,
    active: body.active !== false,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  };
}

// PUBLIC ACTIVE GAMES
app.get("/api/games", async (req, res) => {
  try {
    const snap = await db.collection("games")
      .where("active", "==", true).get();

    res.set("Cache-Control", "no-store");
    res.json({
      games: snap.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }))
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "গেম লোড করা যায়নি।" });
  }
});

// ADMIN: LOAD ALL GAMES
app.get("/api/admin/games", requireAdmin, async (req, res) => {
  try {
    const snap = await db.collection("games").get();

    res.json({
      games: snap.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }))
    });
  } catch (error) {
    res.status(500).json({ error: "গেম লোড করা যায়নি।" });
  }
});

// ADMIN: ADD GAME
app.post("/api/admin/games", requireAdmin, async (req, res) => {
  try {
    const data = cleanGameInput(req.body || {});
    data.createdAt = admin.firestore.FieldValue.serverTimestamp();

    const ref = await db.collection("games").add(data);

    res.status(201).json({
      ok: true,
      id: ref.id,
      message: "নতুন গেম যোগ হয়েছে।"
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ADMIN: EDIT GAME
app.put("/api/admin/games/:id", requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;

    if (!/^[a-zA-Z0-9_-]{1,150}$/.test(id)) {
      return res.status(400).json({ error: "গেম আইডি ভুল।" });
    }

    const data = cleanGameInput(req.body || {});
    await db.collection("games").doc(id).update(data);

    res.json({ ok: true, message: "গেম আপডেট হয়েছে।" });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ADMIN: ON/OFF GAME
app.post("/api/admin/games/:id/toggle", requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;

    if (!/^[a-zA-Z0-9_-]{1,150}$/.test(id)) {
      return res.status(400).json({ error: "গেম আইডি ভুল।" });
    }

    const ref = db.collection("games").doc(id);

    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);

      if (!snap.exists) throw new Error("গেম পাওয়া যায়নি।");

      tx.update(ref, {
        active: snap.data().active === false,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    });

    res.json({ ok: true, message: "গেমের অবস্থা পরিবর্তন হয়েছে।" });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ADMIN: DELETE GAME
app.delete("/api/admin/games/:id", requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;

    if (!/^[a-zA-Z0-9_-]{1,150}$/.test(id)) {
      return res.status(400).json({ error: "গেম আইডি ভুল।" });
    }

    await db.collection("games").doc(id).delete();

    res.json({ ok: true, message: "গেম মুছে ফেলা হয়েছে।" });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.use((req, res) => {
  res.status(404).send("পৃষ্ঠা পাওয়া যায়নি।");
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("Poranpur running on port " + PORT);
});
