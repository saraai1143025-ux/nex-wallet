const state = { mode: "signup", user: null, events: [] };

const authView = document.querySelector("#authView");
const dashView = document.querySelector("#dashView");
const authForm = document.querySelector("#authForm");
const authSubmit = document.querySelector("#authSubmit");
const nameField = document.querySelector(".name-field");
const userEmail = document.querySelector("#userEmail");
const events = document.querySelector("#events");
const statusText = document.querySelector("#statusText");
const sheet = document.querySelector("#sheet");
const sheetBody = document.querySelector("#sheetBody");
const toast = document.querySelector("#toast");

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove("show"), 1800);
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll("[data-mode]").forEach((button) => button.classList.toggle("active", button.dataset.mode === mode));
  nameField.classList.toggle("hidden", mode === "login");
  authSubmit.textContent = mode === "signup" ? "Create Account" : "Open Wallet";
}

function render() {
  authView.classList.toggle("hidden", Boolean(state.user));
  dashView.classList.toggle("hidden", !state.user);
  statusText.textContent = state.user ? "Online" : "Secure";
  userEmail.textContent = state.user ? state.user.email : "Not signed in";
  events.innerHTML = "";
  if (!state.events.length) {
    events.innerHTML = '<div class="event"><b>No activity yet</b><span>Use any wallet button</span></div>';
    return;
  }
  state.events.forEach((row) => {
    const div = document.createElement("div");
    div.className = "event";
    div.innerHTML = `<div><b>${row.action}</b><span>${row.detail || "Saved in database"}</span></div><span>${new Date(row.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>`;
    events.appendChild(div);
  });
}

async function record(action, detail) {
  const data = await api("/api/action", { action, detail });
  state.events = data.events;
  render();
  showToast(`${action} saved`);
}

function openSheet(action) {
  const content = {
    send: ["Send crypto", "Create a send request. This saves the action in the database.", "Send request created"],
    receive: ["Receive crypto", "Use this sample wallet address screen for deposit flow.", "Receive address opened"],
    swap: ["Swap crypto", "Preview token swap flow and save it to activity.", "Swap preview created"],
    networks: ["Networks", "BTC, ETH, USDT TRC20/BEP20/ERC20, BNB, and USDC ERC20 are shown on the dashboard.", "Networks opened"],
    btc: ["Bitcoin", "Bitcoin wallet/network selected.", "BTC selected"],
    eth: ["Ethereum", "Ethereum/ERC20 wallet/network selected.", "ETH selected"],
    usdt: ["USDT", "USDT networks: TRC20, BEP20, ERC20.", "USDT selected"],
    bnb: ["BNB", "BNB BEP20 wallet/network selected.", "BNB selected"],
    usdc: ["USDC", "USDC ERC20 wallet/network selected.", "USDC selected"],
    refresh: ["Refresh", "Dashboard refresh action is ready.", "Dashboard refreshed"]
  }[action];
  if (!content) return;
  sheetBody.innerHTML = `
    <h3>${content[0]}</h3>
    <p>${content[1]}</p>
    <div class="address">Login and open Receive to load your real deposit address</div>
    <button class="primary" data-save="${action}" data-detail="${content[2]}">${content[2]}</button>
  `;
  sheet.classList.add("open");
}

document.addEventListener("click", async (event) => {
  const target = event.target.closest("button");
  if (!target) return;
  if (target.dataset.mode) setMode(target.dataset.mode);
  if (target.dataset.close !== undefined) sheet.classList.remove("open");
  if (target.dataset.action === "logout") {
    await api("/api/logout", {});
    state.user = null;
    state.events = [];
    render();
    showToast("Logged out");
    return;
  }
  if (target.dataset.action) openSheet(target.dataset.action);
  if (target.dataset.save) {
    sheet.classList.remove("open");
    await record(target.dataset.save, target.dataset.detail);
  }
});

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const payload = {
      name: document.querySelector("#name").value,
      email: document.querySelector("#email").value,
      password: document.querySelector("#password").value
    };
    const data = await api(state.mode === "signup" ? "/api/signup" : "/api/login", payload);
    state.user = data.user;
    state.events = data.events || [];
    render();
    showToast(state.mode === "signup" ? "Account created" : "Logged in");
  } catch (error) {
    showToast(error.message);
  }
});

api("/api/me").then((data) => {
  state.user = data.user;
  state.events = data.events || [];
  render();
}).catch(() => render());

setMode("signup");
