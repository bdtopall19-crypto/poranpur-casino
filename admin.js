
// ======================================
// PORANPUR ADMIN PANEL
// Firebase Authentication + Admin API
// ======================================

const firebaseConfig = {
  apiKey: "AIzaSyDp7djf_SFsF73pZpbrddvq7FF-0ucT1Ps",
  authDomain: "md-morshed-video.firebaseapp.com",
  projectId: "md-morshed-video",
  storageBucket: "md-morshed-video.firebasestorage.app",
  messagingSenderId: "580588752961",
  appId: "1:580588752961:web:636ed6279a3c17c51536c0"
};

if (!firebase.apps.length) {
  firebase.initializeApp(firebaseConfig);
}

const auth = firebase.auth();

const $ = id => document.getElementById(id);

const loginPanel = $("loginPanel");
const adminPanel = $("adminPanel");
const loginStatus = $("loginStatus");
const requestsBox = $("requests");

function showMessage(message, color = "#f5c451") {
  loginStatus.textContent = message;
  loginStatus.style.color = color;
}

async function apiRequest(url, options = {}) {
  const user = auth.currentUser;

  if (!user) throw new Error("আগে লগইন করুন।");

  const token = await user.getIdToken(true);

  const response = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + token,
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "সার্ভার সমস্যা হয়েছে।");
  }

  return data;
}

// Login
$("loginBtn").addEventListener("click", async () => {
  const email = $("email").value.trim();
  const password = $("password").value;

  if (!email || !password) {
    showMessage("ইমেইল ও পাসওয়ার্ড দিন।", "#ff7777");
    return;
  }

  $("loginBtn").disabled = true;
  showMessage("লগইন হচ্ছে...");

  try {
    await auth.signInWithEmailAndPassword(email, password);
    showMessage("লগইন সফল হয়েছে।");
  } catch (error) {
    showMessage("লগইন হয়নি: " + error.message, "#ff7777");
  } finally {
    $("loginBtn").disabled = false;
  }
});

// Login state
auth.onAuthStateChanged(async user => {
  if (!user) {
    loginPanel.hidden = false;
    adminPanel.hidden = true;
    return;
  }

  loginPanel.hidden = true;
  adminPanel.hidden = false;
  $("adminEmail").textContent = "Admin: " + (user.email || "");

  await loadRequests();
});

// Load pending requests
async function loadRequests() {
  requestsBox.textContent = "রিকোয়েস্ট লোড হচ্ছে...";

  try {
    const data = await apiRequest("/api/admin/requests");

    if (!data.requests || data.requests.length === 0) {
      requestsBox.textContent = "কোনো Pending Request নেই।";
      return;
    }

    requestsBox.innerHTML = "";

    data.requests.forEach(request => {
      const card = document.createElement("div");
      card.className = "request";

      const details = document.createElement("pre");
      details.textContent =
        "Request ID: " + request.id +
        "\nUser UID: " + (request.uid || request.userId || "") +
        "\nAmount: " + (request.amount || 0) +
        "\nTransaction ID: " +
        (request.trxId || request.transactionId || "") +
        "\nStatus: " + (request.status || "pending");

      const approve = document.createElement("button");
      approve.textContent = "Approve";

      const reject = document.createElement("button");
      reject.textContent = "Reject";
      reject.className = "reject";

      approve.addEventListener("click", async () => {
        if (!confirm("এই রিকোয়েস্ট অনুমোদন করবেন?")) return;

        approve.disabled = true;

        try {
          const result = await apiRequest(
            "/api/admin/requests/" +
            encodeURIComponent(request.id) +
            "/approve",
            { method: "POST" }
          );

          alert(result.message || "অনুমোদন সফল।");
          await loadRequests();
        } catch (error) {
          alert(error.message);
          approve.disabled = false;
        }
      });

      reject.addEventListener("click", async () => {
        if (!confirm("এই রিকোয়েস্ট বাতিল করবেন?")) return;

        reject.disabled = true;

        try {
          const result = await apiRequest(
            "/api/admin/requests/" +
            encodeURIComponent(request.id) +
            "/reject",
            { method: "POST" }
          );

          alert(result.message || "রিকোয়েস্ট বাতিল হয়েছে।");
          await loadRequests();
        } catch (error) {
          alert(error.message);
          reject.disabled = false;
        }
      });

      card.appendChild(details);
      card.appendChild(approve);
      card.appendChild(reject);
      requestsBox.appendChild(card);
    });

  } catch (error) {
    requestsBox.textContent = "সমস্যা: " + error.message;
  }
}

// Refresh
$("refreshBtn").addEventListener("click", loadRequests);

// Logout
$("logoutBtn").addEventListener("click", async () => {
  try {
    await auth.signOut();
    showMessage("লগআউট হয়েছে।");
  } catch (error) {
    alert(error.message);
  }
});
