// TestMandi API client.
// Talks to the backend in ../testmandi-server. Handles access/refresh token
// storage in localStorage and transparently retries once on a 401 by
// refreshing the access token first.

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";

const TOKEN_KEY = "testmandi_token";
const REFRESH_KEY = "testmandi_refresh";

function getTokens() {
  return {
    token: localStorage.getItem(TOKEN_KEY),
    refreshToken: localStorage.getItem(REFRESH_KEY),
  };
}

function setTokens({ token, refreshToken }) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
}

function clearTokens() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
}

async function rawRequest(path, { method = "GET", body, auth = true } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (auth) {
    const { token } = getTokens();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  return { ok: res.ok, status: res.status, data };
}

// Refreshes the access token using the stored refresh token. Returns true on
// success. Callers should re-attempt their original request once after this.
async function tryRefresh() {
  const { refreshToken } = getTokens();
  if (!refreshToken) return false;
  const { ok, data } = await rawRequest("/api/auth/refresh", { method: "POST", body: { refreshToken }, auth: false });
  if (ok && data?.token) {
    setTokens({ token: data.token, refreshToken: data.refreshToken });
    return true;
  }
  clearTokens();
  return false;
}

// Every authenticated call goes through here so a single expired access
// token doesn't force the user to log in again — it refreshes once, silently.
async function request(path, options = {}) {
  let result = await rawRequest(path, options);
  if (result.status === 401 && options.auth !== false) {
    const refreshed = await tryRefresh();
    if (refreshed) result = await rawRequest(path, options);
  }
  if (!result.ok) {
    const message = result.data?.error || `Request failed (${result.status})`;
    const err = new Error(message);
    err.status = result.status;
    err.data = result.data;
    throw err;
  }
  return result.data;
}

function xhrUpload(path, formData, onProgress) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}${path}`);
    const { token } = getTokens();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* empty body */ }
      resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
    };
    xhr.onerror = () => resolve({ ok: false, status: 0, data: { error: "Upload failed — check your internet connection and try again." } });
    xhr.send(formData);
  });
}

async function uploadWithProgress(path, formData, onProgress) {
  let result = await xhrUpload(path, formData, onProgress);
  if (result.status === 401 && (await tryRefresh())) result = await xhrUpload(path, formData, onProgress);
  if (!result.ok) {
    const err = new Error(result.data?.error || `Upload failed (${result.status})`);
    err.status = result.status;
    throw err;
  }
  return result.data;
}

export const api = {
  baseUrl: API_BASE,
  // ---- session/token management ----
  getStoredTokens: getTokens,
  clearSession: clearTokens,
  isLoggedIn: () => !!getTokens().token,

  // ---- auth ----
  register: (payload) => request("/api/auth/register", { method: "POST", body: payload, auth: false })
    .then((data) => { setTokens(data); return data; }),
  login: (payload) => request("/api/auth/login", { method: "POST", body: payload, auth: false })
    .then((data) => { setTokens(data); return data; }),
  logout: async () => {
    const { refreshToken } = getTokens();
    try { await rawRequest("/api/auth/logout", { method: "POST", body: { refreshToken }, auth: false }); } catch { /* best effort */ }
    clearTokens();
  },
  me: () => request("/api/auth/me"),
  updateAccount: (payload) => request("/api/auth/update-account", { method: "POST", body: payload }).then((data) => { setTokens(data); return data; }),
  verifyEmail: (uid, token) => request("/api/auth/verify-email", { method: "POST", body: { uid, token }, auth: false }),
  resendVerification: () => request("/api/auth/resend-verification", { method: "POST" }),
  verifyOtp: (otp) => request("/api/auth/verify-otp", { method: "POST", body: { otp } }),
  resendOtp: () => request("/api/auth/resend-otp", { method: "POST" }),
  forgotPassword: (email) => request("/api/auth/forgot-password", { method: "POST", body: { email }, auth: false }),
  resetPassword: (uid, token, newPassword) => request("/api/auth/reset-password", { method: "POST", body: { uid, token, newPassword }, auth: false }),

  // ---- categories ----
  getCategories: () => request("/api/categories", { auth: false }),
  addCategory: (name) => request("/api/categories", { method: "POST", body: { name } }),
  removeCategory: (name) => request(`/api/categories/${encodeURIComponent(name)}`, { method: "DELETE" }),

  // ---- tests ----
  getTests: () => request("/api/tests", { auth: false }),
  getMyTests: () => request("/api/tests/mine"),
  // Full question content (with correct answers) for one test — only
  // returned if the logged-in user actually has access to it. Used right
  // when someone starts/resumes an attempt or reviews a completed one,
  // never as part of the public test list.
  getTestFull: (id) => request(`/api/tests/${id}/full`),
  createTest: (draft) => request("/api/tests", { method: "POST", body: draft }),
  deleteTest: (id) => request(`/api/tests/${id}`, { method: "DELETE" }),
  rateTest: (testId, value, reviewText) => request(`/api/tests/${testId}/rate`, { method: "POST", body: { value, reviewText } }),

  // ---- bundles ----
  getBundles: () => request("/api/bundles", { auth: false }),
  getMyBundles: () => request("/api/bundles/mine"),
  createBundle: (draft) => request("/api/bundles", { method: "POST", body: draft }),
  generateQuestions: (payload) => request("/api/seller/generate-questions", { method: "POST", body: payload }),
  scanQuestions: (imageBase64) => request("/api/seller/scan-questions", { method: "POST", body: { imageBase64 } }),
  deleteBundle: (id) => request(`/api/bundles/${id}`, { method: "DELETE" }),
  getMyBundlePurchases: () => request("/api/bundle-purchases/mine"),

  // ---- ads ----
  getActiveAds: () => request("/api/ads", { auth: false }),
  getMyAds: () => request("/api/ads/mine"),
  deleteAd: (id) => request(`/api/ads/${id}`, { method: "DELETE" }),

  // ---- referrals ----
  getMyReferrals: () => request("/api/referrals/mine"),

  // ---- checkout (Razorpay) ----
  createOrder: (payload) => request("/api/checkout/create-order", { method: "POST", body: payload }),
  verifyPayment: (payload) => request("/api/checkout/verify", { method: "POST", body: payload }),
  getMyPurchases: () => request("/api/purchases/mine"),

  // ---- attempts ----
  submitAttempt: (payload) => request("/api/attempts", { method: "POST", body: payload }),
  getMyAttempts: () => request("/api/attempts/mine"),
  createScheduledTest: (payload) => request("/api/scheduled-tests", { method: "POST", body: payload }),
  getScheduledTests: () => request("/api/scheduled-tests"),
  getMyScheduledTests: () => request("/api/scheduled-tests/mine"),
  getLeaderboard: (id) => request(`/api/scheduled-tests/${id}/leaderboard`),
  getTestAnalytics: (testId) => request(`/api/tests/${testId}/analytics`),

  // ---- coupons ----
  createCoupon: (payload) => request("/api/coupons", { method: "POST", body: payload }),
  getMyCoupons: () => request("/api/coupons/mine"),
  deleteCoupon: (id) => request(`/api/coupons/${id}`, { method: "DELETE" }),

  // ---- all-access passes ----
  createAllAccessPass: (payload) => request("/api/all-access-passes", { method: "POST", body: payload }),
  getAllAccessPasses: () => request("/api/all-access-passes"),
  getMyAccessGrants: () => request("/api/all-access-grants/mine"),

  // ---- reviews ----
  getTestReviews: (testId) => request(`/api/tests/${testId}/reviews`),
  getTestSample: (testId) => request(`/api/tests/${testId}/sample`, { auth: false }),

  // ---- wishlist ----
  addToWishlist: (testId) => request(`/api/wishlist/${testId}`, { method: "POST" }),
  removeFromWishlist: (testId) => request(`/api/wishlist/${testId}`, { method: "DELETE" }),

  // ---- seller payouts ----
  saveBankDetails: (payload) => request("/api/payouts/bank", { method: "POST", body: payload }),
  getMyPayouts: () => request("/api/payouts/mine"),
  getSettings: () => request("/api/settings", { auth: false }),
  updateSellerShare: (sellerSharePercent) => request("/api/admin/settings", { method: "PUT", body: { sellerSharePercent } }),
  withdraw: () => request("/api/payouts/withdraw", { method: "POST" }),

  // ---- notifications ----
  getNotifications: () => request("/api/notifications"),
  sendNotification: (payload) => request("/api/notifications", { method: "POST", body: payload }),

  // ---- admin ----
  getAccounts: () => request("/api/admin/accounts"),
  removeAccount: (email) => request(`/api/admin/accounts/${encodeURIComponent(email)}`, { method: "DELETE" }),
  getAdminOverview: () => request("/api/admin/overview"),
  getAdminAllData: () => request("/api/admin/all-data"),
  getAdminPayouts: () => request("/api/admin/payouts"),
  resolveAdminPayout: (id, outcome, reference) => request(`/api/admin/payouts/${id}/resolve`, { method: "POST", body: { outcome, reference } }),
  getAllAdminData: () => request("/api/admin/all-data"),

  // ---- teaching resources (worksheets, notes, slides…) ----
  getResources: () => request("/api/resources", { auth: false }),
  getResourceOptions: () => request("/api/resources/options", { auth: false }),
  getMyResources: () => request("/api/resources/mine"),
  getResourceReviews: (id) => request(`/api/resources/${id}/reviews`, { auth: false }),
  rateResource: (id, value, reviewText) => request(`/api/resources/${id}/rate`, { method: "POST", body: { value, reviewText } }),
  updateResource: (id, patch) => request(`/api/resources/${id}`, { method: "PATCH", body: patch }),
  deleteResource: (id) => request(`/api/resources/${id}`, { method: "DELETE" }),
  getResourceDownload: (id) => request(`/api/resources/${id}/download`),
  getMyResourcePurchases: () => request("/api/resource-purchases/mine"),
  testCoverUrl: (id, v) => `${API_BASE}/api/tests/${id}/cover${v ? `?v=${v}` : ""}`,
  uploadTestCover: (id, formData) => uploadWithProgress(`/api/tests/${id}/cover`, formData),
  removeTestCover: (id) => request(`/api/tests/${id}/cover`, { method: "DELETE" }),
  resourceImageUrl: (id, slot) => `${API_BASE}/api/resources/${id}/image/${slot}`,
  // Multipart upload with progress (XHR, since fetch can't report upload
  // progress). Retries once after refreshing an expired access token.
  uploadResource: (formData, onProgress) => uploadWithProgress("/api/resources", formData, onProgress),

  // ---- follow a seller ----
  getSellerProfile: (email) => request(`/api/sellers/${encodeURIComponent(email)}/profile`, { auth: false }),
  followSeller: (email) => request(`/api/sellers/${encodeURIComponent(email)}/follow`, { method: "POST" }),
  unfollowSeller: (email) => request(`/api/sellers/${encodeURIComponent(email)}/follow`, { method: "DELETE" }),
  getMyFollowers: () => request("/api/sellers/me/followers"),

  // ---- cart ----
  quoteCart: (payload) => request("/api/checkout/quote", { method: "POST", body: payload }),

  // ---- admin: resource categories and class levels ----
  addResourceTaxonomy: (list, name) => request(`/api/admin/resource-taxonomy/${list}`, { method: "POST", body: { name } }),
  removeResourceTaxonomy: (list, name) => request(`/api/admin/resource-taxonomy/${list}/${encodeURIComponent(name)}`, { method: "DELETE" }),

  // ---- chat ----
  chat: (messages, roleHint, name) => request("/api/chat", { method: "POST", body: { messages, roleHint, name }, auth: false }),
};
