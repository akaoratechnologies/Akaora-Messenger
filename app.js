import { initializeApp } from 'firebase/app';
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithCustomToken,
  signInWithPopup,
  GoogleAuthProvider,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  sendPasswordResetEmail,
  sendEmailVerification,
  signOut,
  updateProfile,
  deleteUser,
  EmailAuthProvider,
  PhoneAuthProvider,
  linkWithCredential,
  linkWithPopup,
  reload,
  getIdToken
} from 'firebase/auth';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  memoryLocalCache,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  runTransaction,
  writeBatch,
  startAfter,
  terminate,
  clearIndexedDbPersistence,
  deleteField
} from 'firebase/firestore';
import {
  getStorage,
  ref,
  uploadBytesResumable,
  getDownloadURL
} from 'firebase/storage';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getMessaging, getToken, onMessage, isSupported as messagingSupported } from 'firebase/messaging';
import { firebaseConfig, appCheckSiteKey, webPushVapidKey } from './firebase-config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const trustedDeviceCache = localStorage.getItem('akaoraMessengerTrustedDevice') === 'true';
const db = initializeFirestore(app, {
  localCache: trustedDeviceCache
    ? persistentLocalCache({ tabManager: persistentMultipleTabManager() })
    : memoryLocalCache()
});
const storage = getStorage(app);
const functions = getFunctions(app, 'asia-south1');
const registerUsernameAccount = httpsCallable(functions, 'registerUsernameAccount');
const loginWithUsername = httpsCallable(functions, 'loginWithUsername');
const findUserIdentity = httpsCallable(functions, 'findUserIdentity');
const syncPrivateIdentity = httpsCallable(functions, 'syncPrivateIdentity');
const changeUsernamePassword = httpsCallable(functions, 'changeUsernamePassword');
let messaging = null;
let serviceWorkerRegistration = null;
if (appCheckSiteKey) {
  try {
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey),
      isTokenAutoRefreshEnabled: true
    });
  } catch (error) {
    console.warn('Firebase App Check could not be initialized', error);
  }
}
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
setPersistence(auth, browserLocalPersistence).catch(console.error);
auth.useDeviceLanguage();

const $ = (selector, scope = document) => scope.querySelector(selector);
const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];
const MOBILE_BREAKPOINT = 900;
const SETTINGS_KEY = 'akaoraMessengerFirebaseSettings';
const PREFS_KEY = 'akaoraMessengerChatPrefs';
const GUEST_DATA_KEY = 'akaoraMessengerGuestDataV1';
const TRUSTED_DEVICE_KEY = 'akaoraMessengerTrustedDevice';
const MESSAGE_PAGE_SIZE = 100;
const NOTIFICATION_PROMPT_KEY = 'akaoraMessengerNotificationPrompted';
const MAX_TEXT_LENGTH = 5000;
const isMobileLayout = () => window.innerWidth <= MOBILE_BREAKPOINT;
let previousMobileLayout = isMobileLayout();

const state = {
  user: null,
  profile: null,
  isGuest: false,
  guestData: null,
  profiles: new Map(),
  chats: [],
  messages: [],
  messageDocs: new Map(),
  liveMessageIds: new Set(),
  olderMessageIds: new Set(),
  oldestMessageDoc: null,
  hasOlderMessages: false,
  loadingOlderMessages: false,
  calls: [],
  activeChatId: null,
  deepLinkChatId: new URLSearchParams(location.search).get('chat'),
  section: 'chats',
  filter: 'all',
  replying: null,
  editingId: null,
  authMode: 'signin',
  authMethod: 'email',
  authProvisioning: false,
  phoneConfirmation: null,
  recaptchaVerifier: null,
  chatsUnsub: null,
  messagesUnsub: null,
  callsUnsub: null,
  incomingCallsUnsub: null,
  typingUnsub: null,
  typingStopTimer: null,
  typingExpiryTimer: null,
  lastTypingWrite: 0,
  presenceTimer: null,
  linkPhoneVerificationId: null,
  messagingUnsub: null,
  currentCall: null,
  mediaRecorder: null,
  recordedChunks: [],
  recordingStartedAt: 0,
  settings: {
    theme: 'light',
    compact: false,
    reducedMotion: false,
    notifications: true,
    readReceipts: true,
    ...loadJson(SETTINGS_KEY, {}),
    trustedDevice: trustedDeviceCache
  },
  chatPrefs: loadJson(PREFS_KEY, {})
};

const iconPaths = {
  message:'<path d="M8 18 3 21l1.5-4.5A8 8 0 1 1 8 18Z"/>',
  phone:'<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.4 19.4 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.3 1.8.7 2.6a2 2 0 0 1-.5 2.1L8 9.7a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.8.4 1.7.6 2.6.7a2 2 0 0 1 2 2.3Z"/>',
  users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  group:'<path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><path d="M20 8v6M23 11h-6"/>',
  bookmark:'<path d="M19 21 12 16l-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3V2.8h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  search:'<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  video:'<path d="m16 13 5 3V8l-5 3Z"/><rect x="3" y="5" width="13" height="14" rx="2"/>',
  info:'<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  arrowLeft:'<path d="m15 18-6-6 6-6"/>',
  x:'<path d="M18 6 6 18M6 6l12 12"/>',
  smile:'<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01"/>',
  paperclip:'<path d="m21.4 11.6-8.9 8.9a6 6 0 0 1-8.5-8.5l9.6-9.6a4 4 0 0 1 5.7 5.7l-9.6 9.6a2 2 0 0 1-2.8-2.8l8.9-8.9"/>',
  mic:'<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"/>',
  send:'<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  image:'<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  file:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
  userPlus:'<path d="M15 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  chevronDown:'<path d="m6 9 6 6 6-6"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  checks:'<path d="m1 12 4 4L15 6"/><path d="m9 12 4 4L23 6"/>',
  pin:'<path d="m12 17 5 5M14 3l7 7-4 4-7-7Z"/><path d="m6 11 7 7M2 22l7-7"/>',
  mute:'<path d="m11 5-5 4H2v6h4l5 4Z"/><path d="m22 9-6 6M16 9l6 6"/>',
  download:'<path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M5 21h14"/>',
  play:'<path d="m8 5 11 7-11 7Z"/>',
  pause:'<path d="M9 5H5v14h4ZM19 5h-4v14h4Z"/>',
  reply:'<path d="m9 17-5-5 5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
  copy:'<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  edit:'<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/>',
  trash:'<path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6"/>',
  forward:'<path d="m15 17 5-5-5-5"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>',
  archive:'<path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4"/>',
  bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/>',
  logout:'<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  upload:'<path d="M12 21V9m0 0-4 4m4-4 4 4"/><path d="M5 3h14"/>',
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  stop:'<rect x="6" y="6" width="12" height="12" rx="2"/>',
  external:'<path d="M15 3h6v6M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'
};

function svg(name, cls = '') {
  const key = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${iconPaths[key] || iconPaths.info}</svg>`;
}

function hydrateIcons(scope = document) {
  $$('[data-icon]', scope).forEach((el) => { el.innerHTML = svg(el.dataset.icon); });
}

function loadJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

function guestUsernameFromName(name = 'guest') {
  const base = normalizeUsername(String(name).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '')).slice(0, 18) || 'guest';
  const occupied = new Set([
    state.guestData?.profile?.username,
    ...Object.values(state.guestData?.profiles || {}).map((profile) => profile.username)
  ].filter(Boolean));
  let candidate = base.length >= 3 ? base : `guest_${base}`;
  let counter = 2;
  while (occupied.has(candidate)) candidate = `${base.slice(0, 18)}_${counter++}`;
  return candidate.slice(0, 24);
}

function createEmptyGuestData(profile = null) {
  const uid = profile?.uid || `guest_${cryptoId()}`;
  const displayName = profile?.displayName || 'Guest';
  const username = profile?.username || guestUsernameFromName(displayName);
  return {
    version: 1,
    profile: {
      uid,
      id: uid,
      displayName,
      username,
      usernameLower: username,
      about: profile?.about || 'Local guest on Akaora Messenger',
      photoURL: '',
      online: true,
      lastSeen: Date.now(),
      isGuest: true
    },
    profiles: {},
    chats: [],
    messages: {},
    calls: []
  };
}

function loadGuestData() {
  const stored = loadJson(GUEST_DATA_KEY, null);
  if (!stored?.profile?.uid) return null;
  return {
    version: 1,
    profile: stored.profile,
    profiles: stored.profiles || {},
    chats: Array.isArray(stored.chats) ? stored.chats : [],
    messages: stored.messages || {},
    calls: Array.isArray(stored.calls) ? stored.calls : []
  };
}

function persistGuestData() {
  if (!state.isGuest || !state.guestData) return;
  state.guestData.profile = { ...state.profile, lastSeen: Date.now(), online: state.profile?.online ?? true, isGuest: true };
  state.guestData.profiles = Object.fromEntries([...state.profiles.entries()]);
  state.guestData.chats = state.chats;
  state.guestData.calls = state.calls;
  localStorage.setItem(GUEST_DATA_KEY, JSON.stringify(state.guestData));
}

function syncGuestState() {
  if (!state.isGuest || !state.guestData) return;
  state.profile = state.guestData.profile;
  state.user = {
    uid: state.profile.uid,
    displayName: state.profile.displayName,
    isAnonymous: true,
    isGuest: true
  };
  state.profiles = new Map(Object.entries(state.guestData.profiles || {}));
  state.chats = state.guestData.chats || [];
  state.calls = state.guestData.calls || [];
}

function ensureGuestSavedConversation() {
  const id = `saved_${state.user.uid}`;
  if (state.chats.some((chat) => chat.id === id)) return;
  const now = Date.now();
  state.chats.push({
    id,
    type: 'saved',
    memberIds: [state.user.uid],
    createdBy: state.user.uid,
    title: 'Saved Messages',
    lastMessage: '',
    lastMessageType: 'text',
    lastMessageId: '',
    lastSenderId: state.user.uid,
    readAt: { [state.user.uid]: now },
    createdAt: now,
    updatedAt: now,
    localOnly: true
  });
  state.guestData.messages[id] ||= [];
  persistGuestData();
}

function enterGuestMode(profileInput = null) {
  unsubscribeAll();
  state.isGuest = true;
  state.guestData = loadGuestData() || createEmptyGuestData(profileInput);
  if (profileInput) {
    const username = profileInput.username || guestUsernameFromName(profileInput.displayName);
    state.guestData.profile = {
      ...state.guestData.profile,
      ...profileInput,
      username,
      usernameLower: username,
      uid: state.guestData.profile.uid,
      id: state.guestData.profile.uid,
      online: true,
      lastSeen: Date.now(),
      isGuest: true
    };
  }
  syncGuestState();
  ensureGuestSavedConversation();
  persistGuestData();
  showApp();
  subscribeChats();
  subscribeCalls();
  showToast('Local guest mode', 'Your profile and chats are stored only in this browser.');
}

function showGuestSetupModal() {
  const existing = loadGuestData();
  if (existing?.profile?.uid) {
    enterGuestMode();
    return;
  }
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('users')}</span><h2 id="modalTitle">Create local guest profile</h2><p>Add your name. No email, phone number or Firebase account is required.</p></div><form id="guestProfileForm" class="modal-form"><label>Your name<input class="modal-input" name="displayName" placeholder="Your name" maxlength="50" required></label><label>Local username <small>(optional)</small><span class="username-field"><b>@</b><input class="modal-input" name="username" placeholder="generated_from_name" maxlength="24"></span></label><label>About<textarea name="about">Local guest on Akaora Messenger</textarea></label><div class="guest-warning">Guest mode is anonymous and local. It cannot receive real messages from other devices. Create a Firebase account later to connect with people.</div><div id="guestProfileError" class="form-error"></div><button class="primary-button full-width" type="submit">Open local Messenger</button></form>`);
  $('#guestProfileForm').onsubmit = (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const displayName = String(form.get('displayName') || '').trim();
    let username = normalizeUsername(String(form.get('username') || ''));
    const about = String(form.get('about') || '').trim();
    if (displayName.length < 2) return void ($('#guestProfileError').textContent = 'Enter at least 2 characters for your name.');
    if (username && !validUsername(username)) return void ($('#guestProfileError').textContent = 'Use 3–24 letters, numbers or underscores for the local username.');
    if (!username) username = normalizeUsername(displayName.toLowerCase().replace(/[^a-z0-9_]+/g, '_')).slice(0, 20);
    if (!validUsername(username)) username = `guest_${Math.random().toString(36).slice(2, 7)}`;
    closeModal(true);
    enterGuestMode({ displayName, username, about });
  };
}

function saveUiState() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  localStorage.setItem(PREFS_KEY, JSON.stringify(state.chatPrefs));
}

function syncViewportHeight() {
  const height = Math.round(window.visualViewport?.height || window.innerHeight || document.documentElement.clientHeight);
  document.documentElement.style.setProperty('--app-height', `${height}px`);
}

function syncResponsiveLayout() {
  syncViewportHeight();
  const appView = $('#appView');
  const workspace = $('#workspace');
  if (!appView || !workspace) return;
  const mobile = isMobileLayout();
  const changedMode = mobile !== previousMobileLayout;
  document.body.classList.toggle('mobile-layout', mobile);
  if (!mobile) workspace.classList.remove('mobile-open');
  else if (changedMode && state.activeChatId && !appView.classList.contains('hidden')) workspace.classList.add('mobile-open');
  previousMobileLayout = mobile;
  $('#contextMenu')?.classList.add('hidden');
}

function positionFloating(menu, preferredLeft, preferredTop, estimatedWidth = 190, estimatedHeight = 260) {
  const pad = 8;
  const viewportHeight = window.visualViewport?.height || window.innerHeight;
  const width = Math.min(estimatedWidth, window.innerWidth - pad * 2);
  const height = Math.min(estimatedHeight, viewportHeight - pad * 2);
  menu.style.left = `${Math.max(pad, Math.min(preferredLeft, window.innerWidth - width - pad))}px`;
  menu.style.top = `${Math.max(pad, Math.min(preferredTop, viewportHeight - height - pad))}px`;
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>'"]/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  }[char]));
}

function initials(name = '') {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'AM';
}

function normalizeUsername(value = '') {
  return value.trim().replace(/^@+/, '').toLowerCase();
}

function validUsername(value) {
  return /^[a-z0-9_]{3,24}$/.test(normalizeUsername(value));
}

function authErrorMessage(error) {
  const map = {
    'auth/email-already-in-use': 'An account already exists with this email.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/invalid-credential': 'Email or password is incorrect.',
    'auth/weak-password': 'Use at least 8 characters with a letter and a number.',
    'auth/popup-closed-by-user': 'Google sign-in was closed before completion.',
    'auth/popup-blocked': 'Your browser blocked the Google sign-in popup.',
    'auth/operation-not-allowed': 'This login method is not enabled in Firebase Authentication.',
    'auth/invalid-phone-number': 'Enter the phone number with its country code.',
    'auth/too-many-requests': 'Too many attempts. Please try again later.',
    'auth/code-expired': 'The OTP expired. Request a new code.',
    'auth/invalid-verification-code': 'The OTP is incorrect.',
    'auth/captcha-check-failed': 'The reCAPTCHA check failed. Please try again.',
    'auth/network-request-failed': 'Network connection failed. Check your internet and retry.',
    'auth/user-disabled': 'This account has been disabled.',
    'auth/requires-recent-login': 'Please sign in again before making this sensitive change.',
    'auth/account-exists-with-different-credential': 'An account already exists with the same email using another sign-in method.',
    'permission-denied': 'Firebase Security Rules denied this action.',
    'storage/unauthorized': 'You do not have permission to access this file.',
    'storage/quota-exceeded': 'Firebase Storage quota has been exceeded.',
    'storage/retry-limit-exceeded': 'The upload timed out. Check your connection and retry.',
    'unavailable': 'Firebase is temporarily unavailable. Please retry shortly.'
  };
  return map[error?.code] || error?.message || 'Something went wrong. Please try again.';
}

function timestampMs(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value.seconds) return value.seconds * 1000;
  return Number(value) || 0;
}

function formatTime(value) {
  const ms = timestampMs(value);
  if (!ms) return '';
  const date = new Date(ms);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if ((now - date) / 86400000 < 2) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'short' });
}

function messageTime(value) {
  const ms = timestampMs(value);
  return ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Sending…';
}

function formatBytes(bytes = 0) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / (1024 ** index)).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function safeFilename(name = 'file') {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120);
}

function safeUrl(value, { allowMediaData = false } = {}) {
  const input = String(value || '').trim();
  if (!input) return '';
  if (allowMediaData && /^data:(image|audio)\/[a-z0-9.+-]+;base64,/i.test(input)) return input;
  try {
    const url = new URL(input, location.origin);
    if (url.protocol === 'https:') return url.href;
    if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname)) return url.href;
  } catch {}
  return '';
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  });
}

function randomColor(uid = '') {
  const colors = ['', 'c2', 'c3', 'c4', 'c5'];
  let hash = 0;
  for (const char of uid) hash = ((hash << 5) - hash) + char.charCodeAt(0);
  return colors[Math.abs(hash) % colors.length];
}

function avatar(profile, size = '') {
  const name = profile?.displayName || profile?.name || profile?.title || 'Akaora User';
  const photo = safeUrl(profile?.photoURL || profile?.groupPhotoURL, { allowMediaData: state.isGuest });
  const online = profile?.online && isRecentlyOnline(profile?.lastSeen);
  const inner = photo
    ? `<img src="${escapeHtml(photo)}" alt="${escapeHtml(name)}" referrerpolicy="no-referrer">`
    : escapeHtml(profile?.initials || initials(name));
  return `<div class="avatar ${profile?.color || randomColor(profile?.uid || profile?.id || name)} ${size}">${inner}${online ? '<i class="presence"></i>' : ''}</div>`;
}

function isRecentlyOnline(lastSeen) {
  const ms = timestampMs(lastSeen);
  return ms && Date.now() - ms < 360000;
}

function profileStatus(profile) {
  if (!profile) return 'Akaora Messenger user';
  if (profile.online && isRecentlyOnline(profile.lastSeen)) return 'Online';
  const ms = timestampMs(profile.lastSeen);
  if (!ms) return `@${profile.username || 'user'}`;
  return `Last seen ${new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
}

function getChat(id = state.activeChatId) {
  return state.chats.find((chat) => chat.id === id) || null;
}

function getProfile(uid) {
  if (uid === state.user?.uid) return state.profile;
  return state.profiles.get(uid) || null;
}

function getPrefs(chatId) {
  return state.chatPrefs[chatId] || { pinned: false, muted: false, archived: false };
}

function updatePrefs(chatId, changes) {
  state.chatPrefs[chatId] = { ...getPrefs(chatId), ...changes };
  saveUiState();
  renderCurrentSection();
  renderDetails();
}

function chatPresentation(chat) {
  if (!chat) return { name: 'Conversation', status: '', initials: 'AM', memberIds: [] };
  if (chat.type === 'direct') {
    const otherUid = chat.memberIds.find((uid) => uid !== state.user.uid);
    const profile = getProfile(otherUid);
    return {
      ...profile,
      uid: otherUid,
      name: profile?.displayName || 'Akaora user',
      displayName: profile?.displayName || 'Akaora user',
      status: profileStatus(profile),
      initials: initials(profile?.displayName || 'Akaora user'),
      memberIds: chat.memberIds
    };
  }
  if (chat.type === 'saved') {
    return { ...state.profile, name: 'Saved Messages', displayName: 'Saved Messages', status: 'Private notes', initials: 'ME', memberIds: [state.user.uid] };
  }
  return {
    id: chat.id,
    name: chat.title || 'Untitled group',
    displayName: chat.title || 'Untitled group',
    title: chat.title,
    status: `${chat.memberIds?.length || 0} members`,
    initials: initials(chat.title || 'Group'),
    groupPhotoURL: chat.groupPhotoURL || '',
    memberIds: chat.memberIds || [],
    color: randomColor(chat.id)
  };
}

function chatUnread(chat) {
  if (!chat || chat.lastSenderId === state.user?.uid) return false;
  const lastRead = timestampMs(chat.readAt?.[state.user.uid]);
  return timestampMs(chat.updatedAt) > lastRead;
}

function lastMessagePreview(chat) {
  if (!chat.lastMessage) return 'No messages yet';
  const prefix = chat.lastSenderId === state.user.uid ? 'You: ' : '';
  const typeLabels = { image: '📷 Photo', file: '📎 Document', voice: '🎙 Voice note', contact: '👤 Contact', meet: '🎥 Akaora Meet', call: '📞 Call' };
  return `${prefix}${typeLabels[chat.lastMessageType] || chat.lastMessage}`;
}

function cryptoId() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function showToast(title, message) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.innerHTML = `${svg('info')}<div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(message)}</span></div>`;
  $('#toastStack').appendChild(toast);
  setTimeout(() => toast.remove(), 4200);
}

function setBusy(button, busy, label = 'Please wait…') {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.textContent = label;
  } else {
    button.disabled = false;
    button.textContent = button.dataset.originalText || button.textContent;
  }
}

function showModal(html, options = {}) {
  $('#modalBody').innerHTML = html;
  $('#modalBackdrop').classList.remove('hidden');
  $('#modalClose').classList.toggle('hidden', Boolean(options.locked));
  hydrateIcons($('#modalBackdrop'));
}

function closeModal(force = false) {
  if (state.currentCall && !force) return;
  $('#modalBackdrop').classList.add('hidden');
  $('#modalBody').innerHTML = '';
  $('#modalClose').classList.remove('hidden');
}

function showAuth() {
  $('#authView').classList.remove('hidden');
  $('#appView').classList.add('hidden');
  document.body.classList.remove('guest-mode');
  $('#modeBadge')?.classList.add('hidden');
  $('#authError').textContent = '';
  $('#phoneAuthError').textContent = '';
  const localProfile = loadGuestData()?.profile;
  const guestButton = $('#guestButton');
  if (guestButton) guestButton.innerHTML = localProfile
    ? `<span class="guest-icon">A</span><span><strong>Resume ${escapeHtml(localProfile.displayName)}</strong><small>Open the local anonymous profile on this browser</small></span>`
    : '<span class="guest-icon">A</span><span><strong>Continue Anonymously</strong><small>Create a local profile with your name</small></span>';
  updateAuthMode();
}

function showApp() {
  $('#authView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
  $('#profileInitials').textContent = initials(state.profile?.displayName);
  document.body.classList.toggle('guest-mode', state.isGuest);
  $('#modeBadge')?.classList.toggle('hidden', !state.isGuest);
  if ($('#emptyWorkspaceText')) $('#emptyWorkspaceText').textContent = state.isGuest
    ? 'Create a local contact by name to begin a browser-only conversation.'
    : 'Find someone by @username, verified email or connected phone number.';
  applySettings();
  setSection('chats');
  syncResponsiveLayout();
}

function applySettings() {
  document.body.classList.toggle('dark', state.settings.theme === 'dark');
  document.body.classList.toggle('compact', Boolean(state.settings.compact));
  document.body.classList.toggle('reduced-motion', Boolean(state.settings.reducedMotion));
}

function updateAuthMode() {
  const signup = state.authMode === 'signup';
  $('#authTitle').textContent = signup ? 'Create your account' : 'Welcome back';
  $('#authSubtitle').textContent = signup
    ? 'Choose a unique username and password. Email and phone can be connected later.'
    : 'Sign in with your Akaora username and password.';
  $('#authUsernameLabel').classList.remove('hidden');
  $('#authConfirmPasswordLabel').classList.toggle('hidden', !signup);
  $('#authSubmit').textContent = signup ? 'Create account' : 'Sign in';
  $('#authModeToggle').textContent = signup ? 'Already have an account? Sign in' : 'Create a new account';
  $('#forgotPasswordButton').classList.add('hidden');
  $('#authPassword').autocomplete = signup ? 'new-password' : 'current-password';
  $('#authConfirmPassword').required = signup;
}

function switchAuthMethod(method) {
  state.authMethod = method;
  const email = method === 'email';
  $('#authForm').classList.toggle('hidden', !email);
  $('#phoneAuthForm').classList.toggle('hidden', email);
  $('#emailAuthTab').classList.toggle('active', email);
  $('#phoneAuthTab').classList.toggle('active', !email);
  $('#authModeToggle').classList.toggle('hidden', !email);
  if (!email) ensureRecaptcha().catch((error) => { $('#phoneAuthError').textContent = authErrorMessage(error); });
}

async function ensureRecaptcha() {
  if (state.recaptchaVerifier) return state.recaptchaVerifier;
  state.recaptchaVerifier = new RecaptchaVerifier(auth, 'recaptcha-container', {
    size: 'normal',
    'expired-callback': () => { $('#phoneAuthError').textContent = 'reCAPTCHA expired. Complete it again.'; }
  });
  await state.recaptchaVerifier.render();
  return state.recaptchaVerifier;
}

function resetPhoneAuth() {
  state.phoneConfirmation = null;
  $('#otpFields').classList.add('hidden');
  $('#authOtp').value = '';
  $('#authPhone').disabled = false;
  $('#phoneAuthSubmit').textContent = 'Send OTP';
  $('#changePhoneButton').classList.add('hidden');
  $('#phoneAuthError').textContent = '';
  if (state.recaptchaVerifier) {
    state.recaptchaVerifier.clear();
    state.recaptchaVerifier = null;
    $('#recaptcha-container').innerHTML = '';
  }
  ensureRecaptcha().catch(console.error);
}

async function claimUsername(user, username, profileData = {}) {
  const normalized = normalizeUsername(username);
  if (!validUsername(normalized)) throw new Error('Username must contain 3–24 lowercase letters, numbers or underscores.');
  const userRef = doc(db, 'users', user.uid);
  const privateRef = doc(db, 'privateUsers', user.uid);
  const usernameRef = doc(db, 'usernames', normalized);

  await runTransaction(db, async (transaction) => {
    const [usernameSnap, userSnap, privateSnap] = await Promise.all([
      transaction.get(usernameRef),
      transaction.get(userRef),
      transaction.get(privateRef)
    ]);
    if (usernameSnap.exists() && usernameSnap.data().uid !== user.uid) throw new Error(`@${normalized} is already taken.`);

    const existing = userSnap.exists() ? userSnap.data() : {};
    const privateExisting = privateSnap.exists() ? privateSnap.data() : {};
    const oldUsername = existing.usernameLower;
    if (oldUsername && oldUsername !== normalized) transaction.delete(doc(db, 'usernames', oldUsername));

    transaction.set(usernameRef, {
      uid: user.uid,
      username: normalized,
      createdAt: usernameSnap.data()?.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp()
    }, { merge: true });

    transaction.set(userRef, {
      uid: user.uid,
      displayName: profileData.displayName || existing.displayName || user.displayName || 'Akaora User',
      username: normalized,
      usernameLower: normalized,
      photoURL: profileData.photoURL ?? user.photoURL ?? existing.photoURL ?? '',
      about: profileData.about ?? existing.about ?? 'Available on Akaora Messenger',
      online: true,
      lastSeen: serverTimestamp(),
      createdAt: existing.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
      email: deleteField(),
      phoneNumber: deleteField()
    }, { merge: true });

    const privateEmail = user.email || privateExisting.email || '';
    transaction.set(privateRef, {
      uid: user.uid,
      email: privateEmail,
      emailLower: privateEmail.toLowerCase(),
      emailVerified: Boolean(user.emailVerified || privateExisting.emailVerified),
      phoneNumber: user.phoneNumber || privateExisting.phoneNumber || '',
      providers: user.providerData.map((provider) => provider.providerId),
      searchableByEmail: privateExisting.searchableByEmail ?? true,
      searchableByPhone: privateExisting.searchableByPhone ?? true,
      createdAt: privateExisting.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp()
    }, { merge: true });
  });
}

async function handleEmailAuth(event) {
  event.preventDefault();
  const button = $('#authSubmit');
  const username = normalizeUsername($('#authUsername').value);
  const password = $('#authPassword').value;
  const confirmPassword = $('#authConfirmPassword').value;
  $('#authError').textContent = '';

  if (!validUsername(username)) return void ($('#authError').textContent = 'Username must contain 3–24 letters, numbers or underscores.');
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return void ($('#authError').textContent = 'Use at least 8 characters with a letter and a number.');
  }
  if (state.authMode === 'signup' && password !== confirmPassword) {
    return void ($('#authError').textContent = 'Passwords do not match.');
  }

  setBusy(button, true, state.authMode === 'signup' ? 'Creating account…' : 'Signing in…');
  try {
    state.authProvisioning = state.authMode === 'signup';
    const callable = state.authMode === 'signup' ? registerUsernameAccount : loginWithUsername;
    const result = await callable({ username, password });
    const customToken = result?.data?.token;
    if (!customToken) throw new Error('The server did not return a valid sign-in token.');
    await signInWithCustomToken(auth, customToken);
    if (state.authMode === 'signup') showToast('Account created', `Your Akaora username is @${username}.`);
  } catch (error) {
    $('#authError').textContent = authErrorMessage(error);
  } finally {
    state.authProvisioning = false;
    setBusy(button, false);
  }
}

async function handleGoogleAuth() {
  const button = $('#googleButton');
  setBusy(button, true, 'Opening Google…');
  try { await signInWithPopup(auth, googleProvider); }
  catch (error) { $('#authError').textContent = authErrorMessage(error); }
  finally { setBusy(button, false); }
}

async function handlePhoneAuth(event) {
  event.preventDefault();
  const button = $('#phoneAuthSubmit');
  $('#phoneAuthError').textContent = '';
  setBusy(button, true, state.phoneConfirmation ? 'Verifying…' : 'Sending OTP…');
  try {
    if (!state.phoneConfirmation) {
      const phone = $('#authPhone').value.trim().replace(/[\s()-]/g, '');
      if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error('Use international format, for example +919876543210.');
      const verifier = await ensureRecaptcha();
      state.phoneConfirmation = await signInWithPhoneNumber(auth, phone, verifier);
      $('#otpFields').classList.remove('hidden');
      $('#authPhone').disabled = true;
      $('#phoneAuthSubmit').textContent = 'Verify OTP';
      $('#changePhoneButton').classList.remove('hidden');
      $('#authOtp').focus();
      showToast('OTP sent', `A verification code was sent to ${phone}.`);
    } else {
      const code = $('#authOtp').value.trim();
      if (!/^\d{6}$/.test(code)) throw new Error('Enter the 6-digit OTP.');
      await state.phoneConfirmation.confirm(code);
    }
  } catch (error) {
    $('#phoneAuthError').textContent = authErrorMessage(error);
    if (!state.phoneConfirmation && state.recaptchaVerifier) {
      state.recaptchaVerifier.clear();
      state.recaptchaVerifier = null;
      $('#recaptcha-container').innerHTML = '';
      ensureRecaptcha().catch(console.error);
    }
  } finally {
    setBusy(button, false);
    if (state.phoneConfirmation) button.textContent = 'Verify OTP';
  }
}

async function handleForgotPassword() {
  showToast('Password recovery', 'Connect and verify an email address from Account & Security to enable account recovery.');
}

async function ensureUserProfile(user) {
  const profileRef = doc(db, 'users', user.uid);
  const profileSnap = await getDoc(profileRef);
  if (profileSnap.exists() && profileSnap.data().username) {
    const profileData = profileSnap.data();
    if ('email' in profileData || 'phoneNumber' in profileData) {
      await claimUsername(user, profileData.usernameLower || profileData.username, {
        displayName: profileData.displayName,
        about: profileData.about
      });
      const migrated = await getDoc(profileRef);
      state.profile = { id: user.uid, ...migrated.data() };
    } else {
      state.profile = { id: user.uid, ...profileData };
    }
    return true;
  }

  const suggested = normalizeUsername((user.email?.split('@')[0] || user.displayName || 'akaora_user').replace(/[^a-zA-Z0-9_]/g, '_')).slice(0, 20);
  showApp();
  showUsernameSetupModal(user, suggested);
  return false;
}

function showUsernameSetupModal(user, suggested) {
  showModal(`
    <div class="modal-heading">
      <span class="section-hero-icon">${svg('users')}</span>
      <h2 id="modalTitle">Complete your profile</h2>
      <p>Choose the identity other Akaora Messenger users will search for.</p>
    </div>
    <form id="profileSetupForm" class="modal-form">
      <label>Full name<input class="modal-input" name="displayName" value="${escapeHtml(user.displayName || '')}" required></label>
      <label>Username<span class="username-field"><b>@</b><input class="modal-input" name="username" value="${escapeHtml(suggested)}" maxlength="24" required></span></label>
      <label>About<textarea name="about">Available on Akaora Messenger</textarea></label>
      <div id="profileSetupError" class="form-error"></div>
      <button class="primary-button full-width" type="submit">Continue to Messenger</button>
    </form>`, { locked: true });

  $('#profileSetupForm').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const form = new FormData(event.currentTarget);
    const displayName = String(form.get('displayName') || '').trim();
    const username = normalizeUsername(String(form.get('username') || ''));
    const about = String(form.get('about') || '').trim();
    $('#profileSetupError').textContent = '';
    if (displayName.length < 2) return void ($('#profileSetupError').textContent = 'Enter your full name.');
    if (!validUsername(username)) return void ($('#profileSetupError').textContent = 'Use 3–24 letters, numbers or underscores.');
    setBusy(button, true, 'Saving profile…');
    try {
      await updateProfile(user, { displayName });
      await claimUsername(user, username, { displayName, about });
      state.profile = { uid: user.uid, displayName, username, usernameLower: username, about, email: user.email || '', phoneNumber: user.phoneNumber || '', photoURL: user.photoURL || '' };
      closeModal(true);
      await enterAuthenticatedApp();
    } catch (error) { $('#profileSetupError').textContent = authErrorMessage(error); }
    finally { setBusy(button, false); }
  };
}

async function enterAuthenticatedApp() {
  state.isGuest = false;
  state.guestData = null;
  showApp();
  await refreshAndSyncIdentity().catch(() => {});
  await ensureSavedConversation();
  subscribeChats();
  subscribeCalls();
  startPresenceHeartbeat();
  initializeForegroundMessaging().catch(console.warn);
  if (Notification.permission === 'granted' && state.settings.notifications && webPushVapidKey && !webPushVapidKey.includes('PASTE_')) {
    setTimeout(() => requestPushNotifications().catch(console.warn), 500);
  } else {
    maybePromptNotifications();
  }
}

async function ensureSavedConversation() {
  const id = `saved_${state.user.uid}`;
  const refDoc = doc(db, 'conversations', id);
  const snap = await getDoc(refDoc);
  if (!snap.exists()) {
    await setDoc(refDoc, {
      type: 'saved',
      memberIds: [state.user.uid],
      createdBy: state.user.uid,
      title: 'Saved Messages',
      lastMessage: '',
      lastMessageType: 'text',
      lastMessageId: '',
      lastSenderId: state.user.uid,
      readAt: { [state.user.uid]: serverTimestamp() },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }
}

async function updatePresence(online) {
  if (!state.user) return;
  if (state.isGuest) {
    state.profile = { ...state.profile, online, lastSeen: Date.now() };
    persistGuestData();
    return;
  }
  try {
    await setDoc(doc(db, 'users', state.user.uid), {
      online,
      lastSeen: serverTimestamp(),
      updatedAt: serverTimestamp()
    }, { merge: true });
  } catch (error) { console.warn('Presence update failed', error); }
}

function stopPresenceHeartbeat() {
  if (state.presenceTimer) clearInterval(state.presenceTimer);
  state.presenceTimer = null;
}

function startPresenceHeartbeat() {
  stopPresenceHeartbeat();
  if (!state.user || state.isGuest || document.hidden) return;
  updatePresence(true);
  state.presenceTimer = setInterval(() => {
    if (!document.hidden && state.user && !state.isGuest) updatePresence(true);
  }, 300000);
}

function unsubscribeAll() {
  stopPresenceHeartbeat();
  state.chatsUnsub?.();
  state.messagesUnsub?.();
  state.callsUnsub?.();
  state.incomingCallsUnsub?.();
  state.typingUnsub?.();
  clearTimeout(state.typingStopTimer);
  clearTimeout(state.typingExpiryTimer);
  state.chatsUnsub = state.messagesUnsub = state.callsUnsub = state.incomingCallsUnsub = state.typingUnsub = null;
  cleanupCall(true);
}

async function loadProfiles(uids, force = false) {
  if (state.isGuest) return;
  const missing = [...new Set(uids)].filter((uid) => uid && uid !== state.user.uid && (force || !state.profiles.has(uid)));
  const concurrency = 10;
  for (let index = 0; index < missing.length; index += concurrency) {
    const chunk = missing.slice(index, index + concurrency);
    await Promise.all(chunk.map(async (uid) => {
      try {
        const snap = await getDoc(doc(db, 'users', uid));
        if (snap.exists()) state.profiles.set(uid, { id: uid, uid, ...snap.data() });
      } catch (error) { console.warn('Could not load profile', uid, error); }
    }));
  }
}

function notifyIncomingChat(chat) {
  if (!state.settings.notifications || !('Notification' in window) || Notification.permission !== 'granted') return;
  if (getPrefs(chat.id).muted || chat.lastSenderId === state.user?.uid) return;
  const presentation = chatPresentation(chat);
  const notification = new Notification(presentation.name, {
    body: lastMessagePreview(chat).replace(/^You:\s*/, ''),
    icon: presentation.photoURL || './icon-192.png',
    tag: `akaora-chat-${chat.id}`,
    renotify: true
  });
  notification.onclick = () => {
    window.focus();
    setSection('chats');
    openChat(chat.id);
    notification.close();
  };
}

function subscribeChats() {
  state.chatsUnsub?.();
  if (state.isGuest) {
    state.chats = state.guestData?.chats || [];
    renderCurrentSection();
    updateUnreadBadge();
    return;
  }
  const q = query(collection(db, 'conversations'), where('memberIds', 'array-contains', state.user.uid));
  state.chatsUnsub = onSnapshot(q, async (snapshot) => {
    const previousChats = new Map(state.chats.map((chat) => [chat.id, chat]));
    const chats = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
    await loadProfiles(chats.flatMap((chat) => chat.memberIds || []));
    state.chats = chats.sort((a, b) => timestampMs(b.updatedAt) - timestampMs(a.updatedAt));
    if (previousChats.size) {
      state.chats.forEach((chat) => {
        const previous = previousChats.get(chat.id);
        if (previous && timestampMs(chat.updatedAt) > timestampMs(previous.updatedAt) && chat.id !== state.activeChatId) notifyIncomingChat(chat);
      });
    }
    renderCurrentSection();
    updateUnreadBadge();
    if (state.deepLinkChatId && state.chats.some((chat) => chat.id === state.deepLinkChatId)) {
      const targetChatId = state.deepLinkChatId;
      state.deepLinkChatId = null;
      history.replaceState({}, '', location.pathname);
      setSection('chats');
      openChat(targetChatId).catch(console.warn);
    }
    if (state.activeChatId && !state.chats.some((chat) => chat.id === state.activeChatId)) closeActiveChat();
  }, (error) => {
    console.error(error);
    $('#listContent').innerHTML = emptyState('Unable to load chats', authErrorMessage(error), 'Retry', 'retry-chats');
    $('#listContent [data-empty-action="retry-chats"]')?.addEventListener('click', subscribeChats);
  });
}

function resetMessagePagination() {
  state.messages = [];
  state.messageDocs.clear();
  state.liveMessageIds.clear();
  state.olderMessageIds.clear();
  state.oldestMessageDoc = null;
  state.hasOlderMessages = false;
  state.loadingOlderMessages = false;
}

function syncMessagesFromCache() {
  state.messages = [...state.messageDocs.values()].sort((a, b) => timestampMs(a.createdAt) - timestampMs(b.createdAt));
}

function subscribeMessages(chatId) {
  state.messagesUnsub?.();
  resetMessagePagination();
  if (state.isGuest) {
    state.messages = [...(state.guestData?.messages?.[chatId] || [])].sort((a, b) => timestampMs(a.createdAt) - timestampMs(b.createdAt));
    renderMessages($('#messageSearch').value);
    requestAnimationFrame(scrollMessagesToBottom);
    return;
  }

  renderMessages();
  let initialSnapshot = true;
  const q = query(
    collection(db, 'conversations', chatId, 'messages'),
    orderBy('createdAt', 'desc'),
    limit(MESSAGE_PAGE_SIZE)
  );
  state.messagesUnsub = onSnapshot(q, { includeMetadataChanges: true }, (snapshot) => {
    const nextLiveIds = new Set(snapshot.docs.map((item) => item.id));
    state.liveMessageIds.forEach((id) => {
      if (!nextLiveIds.has(id) && !state.olderMessageIds.has(id)) state.messageDocs.delete(id);
    });
    state.liveMessageIds = nextLiveIds;
    snapshot.docs.forEach((item) => state.messageDocs.set(item.id, {
      id: item.id,
      ...item.data(),
      pending: item.metadata.hasPendingWrites
    }));
    if (initialSnapshot) {
      state.oldestMessageDoc = snapshot.docs.at(-1) || null;
      state.hasOlderMessages = snapshot.size === MESSAGE_PAGE_SIZE;
      initialSnapshot = false;
    }
    syncMessagesFromCache();
    const stage = $('#messageStage');
    const nearBottom = stage.scrollHeight - stage.scrollTop - stage.clientHeight < 180;
    renderMessages($('#messageSearch').value);
    if (nearBottom || state.messages.length <= MESSAGE_PAGE_SIZE) requestAnimationFrame(scrollMessagesToBottom);
  }, (error) => {
    console.error(error);
    $('#messageList').innerHTML = emptyState('Unable to load messages', authErrorMessage(error));
  });
}

async function loadOlderMessages() {
  if (state.isGuest || state.loadingOlderMessages || !state.hasOlderMessages || !state.oldestMessageDoc || !state.activeChatId) return;
  const stage = $('#messageStage');
  const previousHeight = stage.scrollHeight;
  state.loadingOlderMessages = true;
  renderMessages($('#messageSearch').value);
  try {
    const olderQuery = query(
      collection(db, 'conversations', state.activeChatId, 'messages'),
      orderBy('createdAt', 'desc'),
      startAfter(state.oldestMessageDoc),
      limit(MESSAGE_PAGE_SIZE)
    );
    const snapshot = await getDocs(olderQuery);
    snapshot.docs.forEach((item) => {
      state.olderMessageIds.add(item.id);
      state.messageDocs.set(item.id, { id: item.id, ...item.data(), pending: false });
    });
    state.oldestMessageDoc = snapshot.docs.at(-1) || state.oldestMessageDoc;
    state.hasOlderMessages = snapshot.size === MESSAGE_PAGE_SIZE;
    syncMessagesFromCache();
    renderMessages($('#messageSearch').value);
    requestAnimationFrame(() => { stage.scrollTop += stage.scrollHeight - previousHeight; });
  } catch (error) {
    showToast('Could not load older messages', authErrorMessage(error));
  } finally {
    state.loadingOlderMessages = false;
    renderMessages($('#messageSearch').value);
  }
}

async function setTypingState(active) {
  if (state.isGuest || !state.user || !state.activeChatId) return;
  try {
    await setDoc(doc(db, 'conversations', state.activeChatId, 'typing', state.user.uid), {
      uid: state.user.uid,
      displayName: state.profile?.displayName || 'Akaora user',
      active: Boolean(active),
      updatedAt: serverTimestamp()
    }, { merge: true });
  } catch (error) { console.warn('Typing state failed', error); }
}

function handleTypingActivity() {
  resizeComposer();
  if (state.isGuest || !state.activeChatId) return;
  const now = Date.now();
  if (now - state.lastTypingWrite > 1500) {
    state.lastTypingWrite = now;
    setTypingState(true);
  }
  clearTimeout(state.typingStopTimer);
  state.typingStopTimer = setTimeout(() => setTypingState(false), 1800);
}

function hideTypingIndicator() {
  clearTimeout(state.typingExpiryTimer);
  $('#typingIndicator').classList.add('hidden');
}

function subscribeTyping(chatId) {
  state.typingUnsub?.();
  hideTypingIndicator();
  if (state.isGuest) return;
  state.typingUnsub = onSnapshot(collection(db, 'conversations', chatId, 'typing'), (snapshot) => {
    const active = snapshot.docs
      .map((item) => item.data())
      .filter((item) => item.uid !== state.user.uid && item.active && Date.now() - timestampMs(item.updatedAt) < 7000);
    if (!active.length) return hideTypingIndicator();
    const names = active.slice(0, 2).map((item) => item.displayName || 'Someone');
    $('#typingText').textContent = active.length > 2 ? `${names.join(', ')} and others are typing…` : `${names.join(' and ')} ${active.length === 1 ? 'is' : 'are'} typing…`;
    $('#typingIndicator').classList.remove('hidden');
    clearTimeout(state.typingExpiryTimer);
    state.typingExpiryTimer = setTimeout(hideTypingIndicator, 7200);
  }, (error) => console.warn('Typing listener failed', error));
}

function subscribeCalls() {
  state.callsUnsub?.();
  if (state.isGuest) {
    state.calls = state.guestData?.calls || [];
    if (state.section === 'calls') renderCallsPage();
    return;
  }
  const q = query(collection(db, 'calls'), where('participantIds', 'array-contains', state.user.uid));
  state.callsUnsub = onSnapshot(q, async (snapshot) => {
    state.calls = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }))
      .sort((a, b) => timestampMs(b.createdAt) - timestampMs(a.createdAt));
    const participantIds = [...new Set(state.calls.flatMap((call) => call.participantIds || []))];
    await loadProfiles(participantIds).catch((error) => console.warn('Call profiles could not be loaded', error));
    for (const change of snapshot.docChanges()) {
      if (change.type !== 'added' || state.currentCall) continue;
      const call = { id: change.doc.id, ...change.doc.data() };
      const ageMs = Date.now() - timestampMs(call.createdAt);
      if (call.recipientId === state.user.uid && call.status === 'ringing' && ageMs >= 0 && ageMs < 90000) showIncomingCall(call);
    }
    if (state.section === 'calls') renderCallsPage();
  }, (error) => console.warn('Calls listener failed', error));
}

function syncFilterTabs() {
  $$('#filterTabs button').forEach((button) => button.classList.toggle('active', button.dataset.filter === state.filter));
}

function updateUnreadBadge() {
  const count = state.chats.filter(chatUnread).length;
  const badge = $('#navUnreadBadge');
  badge.textContent = count > 99 ? '99+' : count;
  badge.style.display = count ? 'grid' : 'none';
}

function renderCurrentSection() {
  if (!state.user) return;
  if (state.section === 'chats') renderChatList();
  else if (state.section === 'calls') renderCallsPage();
  else if (state.section === 'contacts') renderContactsPage();
  else if (state.section === 'groups') renderGroupsPage();
  else if (state.section === 'saved') renderSavedPage();
  else if (state.section === 'settings') renderSettingsPage();
}

function emptyState(title, text, actionLabel = '', action = '') {
  return `<div class="section-empty"><span class="section-hero-icon">${svg('message')}</span><h3>${escapeHtml(title)}</h3><p>${escapeHtml(text)}</p>${actionLabel ? `<button class="primary-button" data-empty-action="${escapeHtml(action)}">${escapeHtml(actionLabel)}</button>` : ''}</div>`;
}

function renderChatList() {
  const search = $('#chatSearch').value.trim().toLowerCase();
  let chats = [...state.chats];
  chats = chats.filter((chat) => {
    const prefs = getPrefs(chat.id);
    if (state.filter === 'archived') return prefs.archived;
    if (prefs.archived) return false;
    if (state.filter === 'unread' && !chatUnread(chat)) return false;
    if (state.filter === 'groups' && chat.type !== 'group') return false;
    const presentation = chatPresentation(chat);
    return !search || presentation.name.toLowerCase().includes(search) || (presentation.username || '').includes(search) || (chat.lastMessage || '').toLowerCase().includes(search);
  });
  chats.sort((a, b) => {
    const pinDiff = Number(getPrefs(b.id).pinned) - Number(getPrefs(a.id).pinned);
    return pinDiff || timestampMs(b.updatedAt) - timestampMs(a.updatedAt);
  });

  if (!chats.length) {
    $('#listContent').innerHTML = emptyState(
      state.chats.length ? 'No matching conversations' : 'No conversations yet',
      state.chats.length ? 'Try another search or filter.' : (state.isGuest ? 'Create a local contact by name to begin.' : 'Find a person by @username, verified email or connected phone number.'),
      state.isGuest ? 'Create local contact' : 'Start a chat',
      'new-chat'
    );
    $('#listContent [data-empty-action="new-chat"]')?.addEventListener('click', openNewChatModal);
    return;
  }

  $('#listContent').innerHTML = chats.map((chat) => {
    const presentation = chatPresentation(chat);
    const prefs = getPrefs(chat.id);
    const unread = chatUnread(chat);
    return `<button class="chat-item ${chat.id === state.activeChatId ? 'active' : ''} ${unread ? 'unread' : ''}" data-chat-id="${chat.id}">
      ${avatar(presentation)}
      <div class="chat-copy">
        <div class="chat-name-line"><strong>${escapeHtml(presentation.name)}</strong>${prefs.pinned ? svg('pin', 'tiny-state') : prefs.muted ? svg('mute', 'tiny-state') : chat.type === 'group' ? svg('group', 'tiny-state') : ''}</div>
        <div class="chat-preview-line"><span>${escapeHtml(lastMessagePreview(chat))}</span></div>
      </div>
      <div class="meta"><time>${formatTime(chat.updatedAt)}</time>${unread ? '<span class="unread-badge">1</span>' : ''}</div>
    </button>`;
  }).join('');
  $$('[data-chat-id]', $('#listContent')).forEach((button) => button.addEventListener('click', () => openChat(button.dataset.chatId)));
}

function setSection(section) {
  state.section = section;
  if (isMobileLayout()) {
    $('#workspace').classList.remove('mobile-open');
    $('#appView').classList.remove('details-open');
  }
  $$('.rail-button[data-section], .mobile-bottom-nav button').forEach((button) => button.classList.toggle('active', button.dataset.section === section));
  const meta = {
    chats: ['Communication', 'Messages'],
    calls: ['Recent activity', 'Calls'],
    contacts: ['People', 'Contacts'],
    groups: ['Teams', 'Groups'],
    saved: ['Private space', 'Saved'],
    settings: ['Preferences', 'Settings']
  }[section];
  $('#sectionEyebrow').textContent = meta[0];
  $('#sectionTitle').textContent = meta[1];
  $('#chatControls').classList.toggle('hidden', section !== 'chats');
  $('#primaryActionButton').classList.toggle('hidden', !['chats', 'contacts', 'groups'].includes(section));
  renderCurrentSection();
}

function renderContactsPage() {
  const directProfiles = state.chats
    .filter((chat) => chat.type === 'direct')
    .map((chat) => getProfile(chat.memberIds.find((uid) => uid !== state.user.uid)))
    .filter(Boolean)
    .filter((profile, index, array) => array.findIndex((item) => item.uid === profile.uid) === index);

  const intro = state.isGuest
    ? 'Local contacts are stored only in this browser.'
    : 'People you have already messaged appear here.';
  const emptyText = state.isGuest
    ? 'Create a local contact by entering their name.'
    : 'Search an exact @username to add your first contact.';
  const actionText = state.isGuest ? 'Create local contact' : 'Find a person';
  $('#listContent').innerHTML = `<div class="section-page">
    <div class="section-hero"><span class="section-hero-icon">${svg('users')}</span><h3>Contacts</h3><p>${escapeHtml(intro)}</p></div>
    ${directProfiles.length ? directProfiles.map((profile) => `<button class="section-card" data-contact-uid="${profile.uid}">${avatar(profile)}<div class="section-card-copy"><strong>${escapeHtml(profile.displayName)}</strong><small>@${escapeHtml(profile.username || 'local')} · ${state.isGuest ? 'Local contact' : escapeHtml(profileStatus(profile))}</small></div>${state.isGuest ? '<span class="guest-local-label">Local</span>' : svg('message')}</button>`).join('') : emptyState('No contacts yet', emptyText, actionText, 'new-chat')}
  </div>`;
  $$('[data-contact-uid]').forEach((button) => button.addEventListener('click', () => startDirectChat(button.dataset.contactUid)));
  $('#listContent [data-empty-action="new-chat"]')?.addEventListener('click', openNewChatModal);
}

function renderGroupsPage() {
  const groups = state.chats.filter((chat) => chat.type === 'group');
  const intro = state.isGuest ? 'Create browser-only groups with your local contacts.' : 'Create project and team conversations.';
  const emptyText = state.isGuest ? 'Create a local group using contact names.' : 'Create a group using the @usernames of your participants.';
  $('#listContent').innerHTML = `<div class="section-page">
    <div class="section-hero"><span class="section-hero-icon">${svg('group')}</span><h3>Groups</h3><p>${escapeHtml(intro)}</p></div>
    ${groups.length ? groups.map((chat) => { const presentation = chatPresentation(chat); return `<button class="section-card" data-group-id="${chat.id}">${avatar(presentation)}<div class="section-card-copy"><strong>${escapeHtml(presentation.name)}</strong><small>${chat.memberIds.length} members${state.isGuest ? ' · Local only' : ''}</small></div>${svg('message')}</button>`; }).join('') : emptyState('No groups yet', emptyText, 'Create group', 'new-group')}
  </div>`;
  $$('[data-group-id]').forEach((button) => button.addEventListener('click', () => openChat(button.dataset.groupId)));
  $('#listContent [data-empty-action="new-group"]')?.addEventListener('click', openCreateGroupModal);
}

function renderSavedPage() {
  const saved = state.chats.find((chat) => chat.type === 'saved');
  const text = state.isGuest ? 'Keep private notes and small files on this browser.' : 'Keep private notes and files synced with your account.';
  $('#listContent').innerHTML = `<div class="section-page"><div class="section-hero"><span class="section-hero-icon">${svg('bookmark')}</span><h3>Saved Messages</h3><p>${escapeHtml(text)}</p></div>${saved ? `<button class="section-card" data-saved-open>${avatar({ displayName: 'Saved Messages', initials: 'ME' })}<div class="section-card-copy"><strong>Saved Messages</strong><small>${escapeHtml(lastMessagePreview(saved))}</small></div>${svg('message')}</button>` : ''}</div>`;
  $('[data-saved-open]')?.addEventListener('click', () => openChat(saved.id));
}

function renderCallsPage() {
  if (state.isGuest) {
    $('#listContent').innerHTML = `<div class="section-page"><div class="section-hero"><span class="section-hero-icon">${svg('phone')}</span><h3>Calls</h3><p>Real calls need a Firebase account and another connected user.</p></div>${emptyState('Calls unavailable in local mode', 'Create or sign in to an account to use voice and video calling.', 'Create an account', 'upgrade-account')}</div>`;
    $('#listContent [data-empty-action="upgrade-account"]')?.addEventListener('click', upgradeGuestAccount);
    return;
  }
  $('#listContent').innerHTML = `<div class="section-page"><div class="section-hero"><span class="section-hero-icon">${svg('phone')}</span><h3>Calls</h3><p>Direct voice and video call history.</p></div>${state.calls.length ? state.calls.map((call) => {
    const otherUid = call.participantIds?.find((uid) => uid !== state.user.uid);
    const profile = getProfile(otherUid) || { displayName: call.callerName || 'Akaora user', uid: otherUid };
    const label = call.status === 'missed' || call.status === 'rejected' ? call.status : call.type;
    return `<button class="section-card" data-call-conversation="${escapeHtml(call.conversationId || '')}" data-call-type="${escapeHtml(call.type || 'voice')}">${avatar(profile)}<div class="section-card-copy"><strong>${escapeHtml(profile.displayName || 'Akaora user')}</strong><small>${escapeHtml(label)} · ${formatTime(call.createdAt)}</small></div>${svg(call.type === 'video' ? 'video' : 'phone')}</button>`;
  }).join('') : emptyState('No call history', 'Start a direct conversation and use the call buttons.')}</div>`;
  $$('[data-call-conversation]').forEach((button) => button.addEventListener('click', async () => {
    const chat = getChat(button.dataset.callConversation);
    if (!chat) return showToast('Conversation unavailable', 'Open the chat before starting another call.');
    await openChat(chat.id);
    startCall(button.dataset.callType);
  }));
}


async function sha256Hex(value) {
  const data = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function loadPrivateAccount() {
  if (!state.user || state.isGuest) return {};
  try {
    const snap = await getDoc(doc(db, 'privateUsers', state.user.uid));
    return snap.exists() ? snap.data() : {};
  } catch (error) {
    console.warn('Could not load private account', error);
    return {};
  }
}

async function refreshAndSyncIdentity(options = {}) {
  if (!auth.currentUser) return;
  await reload(auth.currentUser).catch(() => {});
  await getIdToken(auth.currentUser, true).catch(() => {});
  await syncPrivateIdentity(options).catch((error) => console.warn('Identity sync failed', error));
  state.user = auth.currentUser;
}

async function requestPushNotifications({ fromPrompt = false } = {}) {
  if (state.isGuest || !state.user) return showToast('Connected account required', 'Push notifications are available for connected accounts.');
  if (!('Notification' in window)) return showToast('Notifications unavailable', 'This browser does not support web notifications.');
  if (!(await messagingSupported())) return showToast('Notifications unavailable', 'Firebase web messaging is not supported in this browser.');
  if (!window.isSecureContext) return showToast('HTTPS required', 'Push notifications require HTTPS or localhost.');
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') {
    state.settings.notifications = false;
    saveUiState();
    return showToast('Notifications not enabled', 'You can enable them later from Settings.');
  }
  if (!webPushVapidKey || webPushVapidKey.includes('PASTE_')) {
    showToast('VAPID key required', 'Add the Firebase Web Push public key in firebase-config.js, then try again.');
    return;
  }
  try {
    messaging ||= getMessaging(app);
    serviceWorkerRegistration ||= await navigator.serviceWorker.ready;
    const token = await getToken(messaging, { vapidKey: webPushVapidKey, serviceWorkerRegistration });
    if (!token) throw new Error('Firebase did not return a notification token.');
    const deviceId = (await sha256Hex(token)).slice(0, 40);
    await setDoc(doc(db, 'users', state.user.uid, 'devices', deviceId), {
      token,
      platform: navigator.userAgentData?.platform || navigator.platform || 'web',
      userAgent: navigator.userAgent.slice(0, 300),
      enabled: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }, { merge: true });
    state.settings.notifications = true;
    saveUiState();
    if (fromPrompt) localStorage.setItem(`${NOTIFICATION_PROMPT_KEY}:${state.user.uid}`, String(Date.now()));
    showToast('Notifications enabled', 'New messages, calls, mentions and reactions can now alert this device.');
  } catch (error) {
    showToast('Notification setup failed', authErrorMessage(error));
  }
}

async function initializeForegroundMessaging() {
  if (state.isGuest || state.messagingUnsub || !(await messagingSupported())) return;
  try {
    messaging ||= getMessaging(app);
    state.messagingUnsub = onMessage(messaging, (payload) => {
      const title = payload.notification?.title || payload.data?.title || 'Akaora Messenger';
      const body = payload.notification?.body || payload.data?.body || 'You have a new notification.';
      showToast(title, body);
      const conversationId = payload.data?.conversationId;
      if (conversationId && document.visibilityState === 'visible') {
        const toast = $('#toastStack .toast:last-child');
        if (toast) {
          toast.style.cursor = 'pointer';
          toast.onclick = () => { setSection('chats'); openChat(conversationId).catch(console.warn); };
        }
      }
    });
  } catch (error) { console.warn('Foreground messaging could not start', error); }
}

function maybePromptNotifications() {
  if (state.isGuest || !state.user || !('Notification' in window) || Notification.permission !== 'default') return;
  const key = `${NOTIFICATION_PROMPT_KEY}:${state.user.uid}`;
  const lastPrompt = Number(localStorage.getItem(key) || 0);
  if (Date.now() - lastPrompt < 7 * 24 * 60 * 60 * 1000) return;
  setTimeout(() => {
    if ($('#modalBackdrop') && !$('#modalBackdrop').classList.contains('hidden')) return;
    showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('bell')}</span><h2 id="modalTitle">Never miss a message</h2><p>Allow notifications for messages, calls, mentions, reactions and group activity.</p></div><div class="notification-permission-card"><strong>Notifications are controlled by your browser</strong><small>The browser permission window appears only after you press Allow notifications.</small></div><div class="modal-actions"><button id="notificationNotNow" class="text-button" type="button">Not now</button><button id="notificationAllow" class="primary-button" type="button">Allow notifications</button></div>`);
    $('#notificationNotNow').onclick = () => { localStorage.setItem(key, String(Date.now())); closeModal(); };
    $('#notificationAllow').onclick = async () => { closeModal(); await requestPushNotifications({ fromPrompt: true }); };
  }, 1200);
}

async function openAccountSecurityModal() {
  if (state.isGuest) return upgradeGuestAccount();
  const privateData = await loadPrivateAccount();
  const providers = new Set((auth.currentUser?.providerData || []).map((item) => item.providerId));
  const email = auth.currentUser?.email || privateData.email || '';
  const phone = auth.currentUser?.phoneNumber || privateData.phoneNumber || '';
  const emailVerified = Boolean(auth.currentUser?.emailVerified);
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('users')}</span><h2 id="modalTitle">Account & Security</h2><p>Your username remains the primary sign-in. Connect verified recovery and discovery methods.</p></div>
    <div class="account-security-list">
      <button class="section-card" id="connectEmailAction"><span class="section-hero-icon">${svg('message')}</span><div class="section-card-copy"><strong>${email ? 'Email connected' : 'Connect email address'}</strong><small>${email ? `${escapeHtml(email)}${emailVerified ? ' · Verified' : ' · Verification pending'}` : 'Recovery, discovery and future email sign-in'}</small></div>${svg('edit')}</button>
      ${email && !emailVerified ? `<button class="section-card" id="resendVerificationAction"><span class="section-hero-icon">${svg('checks')}</span><div class="section-card-copy"><strong>Verify connected email</strong><small>Send a fresh verification link</small></div>${svg('external')}</button>` : ''}
      <button class="section-card" id="connectPhoneAction"><span class="section-hero-icon">${svg('phone')}</span><div class="section-card-copy"><strong>${phone ? 'Phone connected' : 'Connect phone number'}</strong><small>${phone ? escapeHtml(phone) : 'Verify with SMS OTP and enable phone discovery'}</small></div>${svg('edit')}</button>
      <button class="section-card" id="connectGoogleAction"><span class="section-hero-icon"><b>G</b></span><div class="section-card-copy"><strong>${providers.has('google.com') ? 'Google connected' : 'Connect Google account'}</strong><small>${providers.has('google.com') ? 'Google sign-in is available' : 'Use the same chats with Google sign-in'}</small></div>${svg('external')}</button>
      <button class="section-card" id="changeUsernamePasswordAction"><span class="section-hero-icon">${svg('settings')}</span><div class="section-card-copy"><strong>Change username password</strong><small>Update the password used with @${escapeHtml(state.profile?.username || '')}</small></div>${svg('edit')}</button>
    </div>
    <div class="settings-group compact-security-options">
      <div class="setting-row"><div><strong>Find me by verified email</strong><small>Your email remains hidden from search results.</small></div><button class="switch ${privateData.searchableByEmail !== false ? 'on' : ''}" id="emailDiscoveryToggle"></button></div>
      <div class="setting-row"><div><strong>Find me by connected phone</strong><small>Your phone number remains hidden from search results.</small></div><button class="switch ${privateData.searchableByPhone !== false ? 'on' : ''}" id="phoneDiscoveryToggle"></button></div>
    </div>`);
  $('#connectEmailAction').onclick = openConnectEmailModal;
  $('#connectPhoneAction').onclick = openConnectPhoneModal;
  $('#connectGoogleAction').onclick = connectGoogleAccount;
  $('#changeUsernamePasswordAction').onclick = openChangeUsernamePasswordModal;
  $('#resendVerificationAction')?.addEventListener('click', async () => {
    try { await sendEmailVerification(auth.currentUser); showToast('Verification sent', 'Check your connected email inbox.'); }
    catch (error) { showToast('Could not send verification', authErrorMessage(error)); }
  });
  $('#emailDiscoveryToggle').onclick = async (event) => {
    const enabled = !event.currentTarget.classList.contains('on');
    await refreshAndSyncIdentity({ searchableByEmail: enabled });
    event.currentTarget.classList.toggle('on', enabled);
  };
  $('#phoneDiscoveryToggle').onclick = async (event) => {
    const enabled = !event.currentTarget.classList.contains('on');
    await refreshAndSyncIdentity({ searchableByPhone: enabled });
    event.currentTarget.classList.toggle('on', enabled);
  };
}

function openConnectEmailModal() {
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('message')}</span><h2 id="modalTitle">Connect email address</h2><p>The email is verified before it becomes searchable. It is never shown in search results.</p></div><form id="connectEmailForm" class="modal-form"><label>Email address<input class="modal-input" name="email" type="email" autocomplete="email" required placeholder="you@example.com"></label><label>Create email sign-in password<input class="modal-input" name="password" type="password" autocomplete="new-password" minlength="8" required placeholder="At least 8 characters"></label><div id="connectEmailError" class="form-error"></div><button class="primary-button full-width" type="submit">Connect and send verification</button></form>`);
  $('#connectEmailForm').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') || '').trim().toLowerCase();
    const password = String(form.get('password') || '');
    $('#connectEmailError').textContent = '';
    if (!email.includes('@')) return void ($('#connectEmailError').textContent = 'Enter a valid email address.');
    if (password.length < 8) return void ($('#connectEmailError').textContent = 'Use at least 8 characters.');
    setBusy(button, true, 'Connecting…');
    try {
      const credential = EmailAuthProvider.credential(email, password);
      await linkWithCredential(auth.currentUser, credential);
      await sendEmailVerification(auth.currentUser);
      await refreshAndSyncIdentity({ searchableByEmail: true });
      closeModal();
      showToast('Email connected', 'A verification link has been sent. Email discovery activates after verification.');
    } catch (error) { $('#connectEmailError').textContent = authErrorMessage(error); }
    finally { setBusy(button, false); }
  };
}

function openConnectPhoneModal() {
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('phone')}</span><h2 id="modalTitle">Connect phone number</h2><p>Verify your number with an SMS code. The number stays private.</p></div><form id="connectPhoneForm" class="modal-form"><label>Phone number<input class="modal-input" name="phone" type="tel" placeholder="+919876543210" required></label><label id="connectPhoneOtpLabel" class="hidden">Verification code<input class="modal-input" name="otp" inputmode="numeric" maxlength="6" placeholder="6-digit OTP"></label><div id="link-recaptcha-container" class="recaptcha-container"></div><div id="connectPhoneError" class="form-error"></div><button class="primary-button full-width" type="submit">Send OTP</button></form>`);
  let verifier = null;
  let verificationId = null;
  $('#connectPhoneForm').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const form = new FormData(event.currentTarget);
    $('#connectPhoneError').textContent = '';
    setBusy(button, true, verificationId ? 'Verifying…' : 'Sending OTP…');
    try {
      if (!verificationId) {
        const phone = String(form.get('phone') || '').replace(/[\s()-]/g, '');
        if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error('Use international format, for example +919876543210.');
        verifier = new RecaptchaVerifier(auth, 'link-recaptcha-container', { size: 'normal' });
        await verifier.render();
        verificationId = await new PhoneAuthProvider(auth).verifyPhoneNumber(phone, verifier);
        $('#connectPhoneOtpLabel').classList.remove('hidden');
        event.currentTarget.elements.phone.disabled = true;
        button.textContent = 'Verify and connect';
        showToast('OTP sent', `A verification code was sent to ${phone}.`);
      } else {
        const code = String(form.get('otp') || '').trim();
        if (!/^\d{6}$/.test(code)) throw new Error('Enter the 6-digit OTP.');
        await linkWithCredential(auth.currentUser, PhoneAuthProvider.credential(verificationId, code));
        await refreshAndSyncIdentity({ searchableByPhone: true });
        verifier?.clear();
        closeModal();
        showToast('Phone connected', 'Your verified phone can now be used to find your private profile.');
      }
    } catch (error) { $('#connectPhoneError').textContent = authErrorMessage(error); verifier?.clear(); }
    finally { setBusy(button, false); if (verificationId && document.body.contains(button)) button.textContent = 'Verify and connect'; }
  };
}

async function connectGoogleAccount() {
  try {
    await linkWithPopup(auth.currentUser, googleProvider);
    await refreshAndSyncIdentity();
    closeModal();
    showToast('Google connected', 'You can now sign in with the connected Google account.');
  } catch (error) { showToast('Google connection failed', authErrorMessage(error)); }
}

function openChangeUsernamePasswordModal() {
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('settings')}</span><h2 id="modalTitle">Change username password</h2><p>This changes the password used with @${escapeHtml(state.profile?.username || '')}.</p></div><form id="changeUsernamePasswordForm" class="modal-form"><label>Current password<input class="modal-input" name="currentPassword" type="password" autocomplete="current-password" required></label><label>New password<input class="modal-input" name="newPassword" type="password" autocomplete="new-password" minlength="8" required></label><label>Confirm new password<input class="modal-input" name="confirmPassword" type="password" autocomplete="new-password" required></label><div id="changeUsernamePasswordError" class="form-error"></div><button class="primary-button full-width" type="submit">Update password</button></form>`);
  $('#changeUsernamePasswordForm').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const form = new FormData(event.currentTarget);
    const currentPassword = String(form.get('currentPassword') || '');
    const newPassword = String(form.get('newPassword') || '');
    const confirmPassword = String(form.get('confirmPassword') || '');
    if (newPassword !== confirmPassword) return void ($('#changeUsernamePasswordError').textContent = 'New passwords do not match.');
    setBusy(button, true, 'Updating…');
    try {
      await changeUsernamePassword({ currentPassword, newPassword });
      closeModal();
      showToast('Password updated', 'Your username password has been changed.');
    } catch (error) { $('#changeUsernamePasswordError').textContent = authErrorMessage(error); }
    finally { setBusy(button, false); }
  };
}

function renderSettingsPage() {
  const settings = state.settings;
  const accountLabel = state.isGuest ? 'Local guest profile' : 'Firebase account';
  const accountName = state.profile?.displayName || state.user?.displayName || state.user?.email?.split('@')[0] || 'Complete your profile';
  const accountUsername = state.profile?.username || state.profile?.usernameLower || 'choose_username';
  const accountDescription = state.isGuest
    ? `${accountName} · @${accountUsername || 'local'}`
    : `${accountName} · @${accountUsername}`;
  $('#listContent').innerHTML = `<div class="section-page">
    <div class="section-hero"><span class="section-hero-icon">${svg('settings')}</span><h3>Settings</h3><p>Account and interface preferences.</p></div>
    ${state.isGuest ? `<div class="guest-warning">You are using a local guest profile. Chats remain on this browser and cannot connect to real users.</div>` : ''}
    <div class="settings-group">
      <button class="section-card" data-setting="theme"><span class="section-hero-icon">${svg('sun')}</span><div class="section-card-copy"><strong>Dark mode</strong><small>Use a dark workspace and panels</small></div><span class="switch ${settings.theme === 'dark' ? 'on' : ''}"></span></button>
      <button class="section-card" data-setting="compact"><span class="section-hero-icon">${svg('message')}</span><div class="section-card-copy"><strong>Compact layout</strong><small>Reduce conversation spacing</small></div><span class="switch ${settings.compact ? 'on' : ''}"></span></button>
      <button class="section-card" data-setting="notifications"><span class="section-hero-icon">${svg('bell')}</span><div class="section-card-copy"><strong>Push notifications</strong><small>Messages and calls can alert this device even when the app is in the background</small></div><span class="switch ${settings.notifications && 'Notification' in window && Notification.permission === 'granted' ? 'on' : ''}"></span></button>
      <button class="section-card" data-setting="readReceipts"><span class="section-hero-icon">${svg('checks')}</span><div class="section-card-copy"><strong>Read receipts</strong><small>${state.isGuest ? 'Mark local chats as opened' : 'Send read timestamps when chats are opened'}</small></div><span class="switch ${settings.readReceipts ? 'on' : ''}"></span></button>
      ${!state.isGuest ? `<button class="section-card" data-setting="trustedDevice"><span class="section-hero-icon">${svg('download')}</span><div class="section-card-copy"><strong>Offline cache on this device</strong><small>Keep recent Firebase chats available offline only on a trusted device</small></div><span class="switch ${settings.trustedDevice ? 'on' : ''}"></span></button>` : ''}
    </div>
    <div class="settings-group">
      <button class="section-card ${state.isGuest ? 'guest-mode-card' : ''}" id="editProfileSetting"><span class="section-hero-icon">${svg('users')}</span><div class="section-card-copy"><strong>${accountLabel}</strong><small>${escapeHtml(accountDescription)}</small></div>${svg('edit')}</button>
      ${!state.isGuest ? `<button class="section-card" id="accountSecuritySetting"><span class="section-hero-icon">${svg('settings')}</span><div class="section-card-copy"><strong>Account & Security</strong><small>Connect email, phone, Google and manage your username password</small></div>${svg('external')}</button>` : ''}
      ${state.isGuest ? `<button class="section-card upgrade-button" id="upgradeGuestSetting"><span class="section-hero-icon">${svg('upload')}</span><div class="section-card-copy"><strong>Create connected account</strong><small>Use Firebase chats, usernames, uploads and calls</small></div>${svg('external')}</button><button class="section-card" id="resetGuestSetting"><span class="section-hero-icon">${svg('trash')}</span><div class="section-card-copy"><strong>Delete local data</strong><small>Remove this guest profile and all browser-only chats</small></div>${svg('trash')}</button>` : ''}
      <button class="section-card" id="logoutSetting"><span class="section-hero-icon">${svg('logout')}</span><div class="section-card-copy"><strong>${state.isGuest ? 'Exit guest mode' : 'Sign out'}</strong><small>${state.isGuest ? 'Keep local data and return to login' : 'End this Firebase session'}</small></div>${svg('logout')}</button>
    </div>
  </div>`;
  $$('[data-setting]').forEach((button) => button.addEventListener('click', async () => {
    const setting = button.dataset.setting;
    if (setting === 'trustedDevice') {
      const enabled = !state.settings.trustedDevice;
      state.settings.trustedDevice = enabled;
      localStorage.setItem(TRUSTED_DEVICE_KEY, String(enabled));
      saveUiState();
      showToast(enabled ? 'Offline cache enabled' : 'Offline cache disabled', 'The app will reload to apply this trusted-device setting.');
      if (!enabled) {
        try {
          unsubscribeAll();
          await terminate(db);
          await clearIndexedDbPersistence(db);
        } catch (error) { console.warn('Could not clear offline cache', error); }
      }
      setTimeout(() => location.reload(), 700);
      return;
    }
    if (setting === 'notifications') {
      if (!state.settings.notifications || Notification.permission !== 'granted') await requestPushNotifications();
      else {
        state.settings.notifications = false;
        saveUiState();
        showToast('Notifications paused', 'This app will stop showing local alerts. Browser permission remains unchanged.');
      }
      renderSettingsPage();
      return;
    }
    if (setting === 'theme') state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    else state.settings[setting] = !state.settings[setting];
    saveUiState();
    applySettings();
    renderSettingsPage();
  }));
  const editProfileButton = $('#editProfileSetting');
  if (editProfileButton) editProfileButton.onclick = () => { void openProfileModal(); };
  $('#accountSecuritySetting')?.addEventListener('click', () => { void openAccountSecurityModal(); });
  $('#upgradeGuestSetting')?.addEventListener('click', upgradeGuestAccount);
  $('#resetGuestSetting')?.addEventListener('click', confirmResetGuestData);
  $('#logoutSetting').addEventListener('click', logout);
}

async function openChat(chatId) {
  const chat = getChat(chatId);
  if (!chat) return;
  if (state.activeChatId && state.activeChatId !== chatId) await setTypingState(false);
  state.activeChatId = chatId;
  state.replying = null;
  state.editingId = null;
  $('#replyBar').classList.add('hidden');
  $('#editBar').classList.add('hidden');
  $('#messageInput').value = '';
  $('#emptyWorkspace').classList.add('hidden');
  $('#chatWorkspace').classList.remove('hidden');
  if (isMobileLayout()) $('#workspace').classList.add('mobile-open');
  if (!state.isGuest && chat.type === 'direct') {
    const otherUid = chat.memberIds.find((uid) => uid !== state.user.uid);
    if (otherUid) await loadProfiles([otherUid], true);
  }
  renderChatHeader();
  renderDetails();
  renderChatList();
  subscribeMessages(chatId);
  subscribeTyping(chatId);
  await markChatRead(chat);
}

function closeActiveChat() {
  setTypingState(false);
  state.activeChatId = null;
  state.messagesUnsub?.();
  state.typingUnsub?.();
  state.messagesUnsub = null;
  state.typingUnsub = null;
  hideTypingIndicator();
  resetMessagePagination();
  $('#chatWorkspace').classList.add('hidden');
  $('#emptyWorkspace').classList.remove('hidden');
  $('#workspace').classList.remove('mobile-open');
}

function renderChatHeader() {
  const chat = getChat();
  if (!chat) return;
  const presentation = chatPresentation(chat);
  $('#activeChatAvatar').innerHTML = avatar(presentation);
  $('#activeChatName').textContent = presentation.name;
  $('#activeChatStatus').textContent = presentation.status;
  const direct = chat.type === 'direct' && !state.isGuest;
  $('#voiceCallButton').classList.toggle('hidden', !direct);
  $('#videoCallButton').classList.toggle('hidden', !direct);
}

async function markChatRead(chat) {
  if (!state.settings.readReceipts || !chat || !state.user) return;
  if (state.isGuest) {
    chat.readAt = { ...(chat.readAt || {}), [state.user.uid]: Date.now() };
    persistGuestData();
    renderChatList();
    return;
  }
  try { await updateDoc(doc(db, 'conversations', chat.id), { [`readAt.${state.user.uid}`]: serverTimestamp() }); }
  catch (error) { console.warn('Read receipt failed', error); }
}

function renderMessages(search = '') {
  const chat = getChat();
  if (!chat) return;
  const term = String(search || '').trim().toLowerCase();
  const filtered = state.messages.filter((message) => !term || (message.text || message.fileName || message.contactName || message.meetTitle || '').toLowerCase().includes(term));
  if (!filtered.length) {
    $('#messageList').innerHTML = emptyState(term ? 'No matching messages' : 'No messages yet', term ? 'Try a different phrase.' : 'Send the first message in this conversation.');
    return;
  }
  const historyControl = !term && !state.isGuest && (state.hasOlderMessages || state.loadingOlderMessages)
    ? `<div class="message-history-control"><button type="button" data-load-older ${state.loadingOlderMessages ? 'disabled' : ''}>${state.loadingOlderMessages ? 'Loading…' : 'Load older messages'}</button></div>`
    : '';
  let previousDate = '';
  $('#messageList').innerHTML = historyControl + filtered.map((message) => {
    const ms = timestampMs(message.createdAt);
    const dateLabel = ms ? new Date(ms).toLocaleDateString([], { dateStyle: 'medium' }) : 'Sending';
    const separator = dateLabel !== previousDate ? `<div class="date-separator"><span>${escapeHtml(dateLabel)}</span></div>` : '';
    previousDate = dateLabel;
    return `${separator}${messageTemplate(message, chat)}`;
  }).join('');

  $('[data-load-older]')?.addEventListener('click', loadOlderMessages);
  $$('[data-message-menu]').forEach((button) => button.addEventListener('click', (event) => openMessageMenu(event, button.dataset.messageMenu)));
  $$('[data-download-url]').forEach((button) => button.addEventListener('click', () => {
    const url = safeUrl(button.dataset.downloadUrl, { allowMediaData: state.isGuest });
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
    else showToast('Blocked unsafe link', 'This attachment URL is not allowed.');
  }));
  $$('[data-meet-url]').forEach((button) => button.addEventListener('click', () => {
    navigator.clipboard?.writeText(button.dataset.meetUrl);
    showToast('Meeting link copied', button.dataset.meetUrl);
  }));
  $$('[data-contact-username]').forEach((button) => button.addEventListener('click', () => searchAndStart(button.dataset.contactUsername)));
  $$('[data-audio-url]').forEach((button) => button.addEventListener('click', () => toggleAudio(button)));
}

function messageTemplate(message, chat) {
  const mine = message.senderId === state.user.uid;
  const sender = getProfile(message.senderId);
  const senderName = mine ? 'You' : sender?.displayName || message.senderName || 'Akaora user';
  const reply = message.replyTo ? `<div class="quoted-message"><strong>${escapeHtml(message.replyTo.name || 'Message')}</strong><span>${escapeHtml(message.replyTo.text || 'Attachment')}</span></div>` : '';
  const reactions = message.reactions ? Object.values(message.reactions).filter(Boolean) : [];
  const reactionCounts = reactions.reduce((map, emoji) => ({ ...map, [emoji]: (map[emoji] || 0) + 1 }), {});
  const fileUrl = safeUrl(message.fileUrl, { allowMediaData: state.isGuest });
  const meetUrl = safeUrl(message.meetUrl);
  let content = '';

  if (message.deleted) content = '<p class="deleted-copy">This message was deleted.</p>';
  else if (message.type === 'image') content = `<button class="message-image-button" data-download-url="${escapeHtml(fileUrl)}"><img class="message-image" src="${escapeHtml(fileUrl)}" alt="${escapeHtml(message.fileName || 'Shared image')}"></button>${message.text ? `<p>${escapeHtml(message.text)}</p>` : ''}`;
  else if (message.type === 'file') content = `<button class="file-card" data-download-url="${escapeHtml(fileUrl)}"><span>${svg('file')}</span><div class="file-copy"><strong>${escapeHtml(message.fileName || 'Document')}</strong><small>${escapeHtml(message.fileSize || '')}</small></div>${svg('download')}</button>`;
  else if (message.type === 'voice') content = `<button class="voice-card" data-audio-url="${escapeHtml(fileUrl)}"><span class="voice-play">${svg('play')}</span><span class="waveform"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span><small>${Math.max(1, Number(message.duration || 1))}s</small><audio preload="metadata" src="${escapeHtml(fileUrl)}"></audio></button>`;
  else if (message.type === 'contact') content = `<button class="contact-message-card" data-contact-username="${escapeHtml(message.contactUsername)}">${avatar({ displayName: message.contactName, photoURL: message.contactPhotoURL })}<div><strong>${escapeHtml(message.contactName)}</strong><small>@${escapeHtml(message.contactUsername)}</small></div>${svg('message')}</button>`;
  else if (message.type === 'meet') content = `<div class="meet-card"><span>${svg('video')}</span><div><strong>${escapeHtml(message.meetTitle || 'Akaora Meet')}</strong><small>${escapeHtml(message.meetSubtitle || 'Meeting invitation')}</small></div><button data-meet-url="${escapeHtml(meetUrl)}">Copy link</button></div>`;
  else content = `<p>${escapeHtml(message.text || '').replace(/\n/g, '<br>')}</p>`;

  const status = mine ? `<span title="${message.pending ? 'Sending' : 'Sent'}">${message.pending ? svg('check') : svg('checks')}</span>` : '';
  return `<div class="message-row ${mine ? 'outgoing' : 'incoming'}" data-message-id="${message.id}">
    ${!mine && chat.type === 'group' ? avatar(sender || { displayName: senderName, uid: message.senderId }) : ''}
    <div class="message-bubble">
      ${!mine && chat.type === 'group' ? `<div class="message-sender">${escapeHtml(senderName)}</div>` : ''}
      ${reply}${content}
      <div class="message-meta"><span>${messageTime(message.createdAt)}</span>${message.edited ? '<span>Edited</span>' : ''}${status}</div>
      ${Object.keys(reactionCounts).length ? `<div class="reaction-row">${Object.entries(reactionCounts).map(([emoji, count]) => `<button>${escapeHtml(emoji)} ${count}</button>`).join('')}</div>` : ''}
    </div>
    <button class="message-more" data-message-menu="${message.id}" aria-label="Message actions">${svg('more')}</button>
  </div>`;
}

function scrollMessagesToBottom() {
  const stage = $('#messageStage');
  stage.scrollTop = stage.scrollHeight;
}

function validateMessageText(text, label = 'Message') {
  const value = String(text || '');
  if (value.length > MAX_TEXT_LENGTH) throw new Error(`${label} cannot exceed ${MAX_TEXT_LENGTH.toLocaleString()} characters.`);
  return value;
}

async function sendCurrentMessage() {
  const chat = getChat();
  const input = $('#messageInput');
  const text = input.value.trim();
  if (!chat || !text) return;
  if (text.length > MAX_TEXT_LENGTH) return showToast('Message too long', `Messages can contain up to ${MAX_TEXT_LENGTH.toLocaleString()} characters.`);
  const button = $('#sendButton');
  clearTimeout(state.typingStopTimer);
  setTypingState(false);
  button.disabled = true;
  try {
    if (state.editingId) {
      const message = state.messages.find((item) => item.id === state.editingId);
      if (!message || message.senderId !== state.user.uid) throw new Error('You can only edit your own message.');
      if (state.isGuest) {
        message.text = text;
        message.edited = true;
        message.updatedAt = Date.now();
        persistGuestData();
        renderMessages($('#messageSearch').value);
      } else {
        await updateDoc(doc(db, 'conversations', chat.id, 'messages', message.id), { text, edited: true, updatedAt: serverTimestamp() });
      }
      state.editingId = null;
      $('#editBar').classList.add('hidden');
    } else {
      await createMessage(chat, {
        type: 'text',
        text,
        replyTo: state.replying ? {
          id: state.replying.id,
          senderId: state.replying.senderId,
          name: state.replying.senderId === state.user.uid ? 'You' : (getProfile(state.replying.senderId)?.displayName || 'Akaora user'),
          text: String(state.replying.text || state.replying.fileName || 'Attachment').slice(0, 500)
        } : null
      });
    }
    input.value = '';
    state.replying = null;
    $('#replyBar').classList.add('hidden');
    resizeComposer();
  } catch (error) { showToast('Message not sent', authErrorMessage(error)); }
  finally { button.disabled = false; }
}

async function createMessage(chat, payload) {
  if (state.isGuest) {
    const now = Date.now();
    const message = {
      id: `local_message_${cryptoId()}`,
      senderId: state.user.uid,
      senderName: state.profile.displayName,
      type: payload.type || 'text',
      text: payload.text || '',
      createdAt: now,
      updatedAt: now,
      deleted: false,
      edited: false,
      reactions: {},
      ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
      ...(payload.fileUrl ? { fileUrl: payload.fileUrl } : {}),
      ...(payload.fileName ? { fileName: safeFilename(payload.fileName).slice(0, 240) } : {}),
      ...(payload.fileSize ? { fileSize: payload.fileSize } : {}),
      ...(payload.mimeType ? { mimeType: payload.mimeType } : {}),
      ...(payload.duration ? { duration: payload.duration } : {}),
      ...(payload.contactUid ? { contactUid: payload.contactUid } : {}),
      ...(payload.contactName ? { contactName: payload.contactName } : {}),
      ...(payload.contactUsername ? { contactUsername: payload.contactUsername } : {}),
      ...(payload.contactPhotoURL ? { contactPhotoURL: payload.contactPhotoURL } : {}),
      ...(payload.meetTitle ? { meetTitle: payload.meetTitle } : {}),
      ...(payload.meetSubtitle ? { meetSubtitle: payload.meetSubtitle } : {}),
      ...(payload.meetUrl ? { meetUrl: payload.meetUrl } : {})
    };
    state.guestData.messages[chat.id] ||= [];
    state.guestData.messages[chat.id].push(message);
    state.messages = [...state.guestData.messages[chat.id]];
    const preview = payload.type === 'text' ? payload.text : ({ image: 'Photo', file: 'Document', voice: 'Voice note', contact: 'Contact', meet: 'Akaora Meet' }[payload.type] || 'Message');
    Object.assign(chat, {
      lastMessage: String(preview || '').slice(0, 160),
      lastMessageType: payload.type || 'text',
      lastMessageId: message.id,
      lastSenderId: state.user.uid,
      updatedAt: now,
      readAt: { ...(chat.readAt || {}), [state.user.uid]: now }
    });
    persistGuestData();
    renderMessages($('#messageSearch').value);
    renderChatList();
    requestAnimationFrame(scrollMessagesToBottom);
    return message;
  }

  const message = {
    senderId: state.user.uid,
    type: payload.type || 'text',
    text: payload.text || '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    deleted: false,
    edited: false,
    reactions: {},
    ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
    ...(payload.fileUrl ? { fileUrl: payload.fileUrl } : {}),
    ...(payload.fileName ? { fileName: safeFilename(payload.fileName).slice(0, 240) } : {}),
    ...(payload.fileSize ? { fileSize: payload.fileSize } : {}),
    ...(payload.mimeType ? { mimeType: payload.mimeType } : {}),
    ...(payload.duration ? { duration: payload.duration } : {}),
    ...(payload.contactUid ? { contactUid: payload.contactUid } : {}),
    ...(payload.contactName ? { contactName: payload.contactName } : {}),
    ...(payload.contactUsername ? { contactUsername: payload.contactUsername } : {}),
    ...(payload.contactPhotoURL ? { contactPhotoURL: payload.contactPhotoURL } : {}),
    ...(payload.meetTitle ? { meetTitle: payload.meetTitle } : {}),
    ...(payload.meetSubtitle ? { meetSubtitle: payload.meetSubtitle } : {}),
    ...(payload.meetUrl ? { meetUrl: payload.meetUrl } : {})
  };
  validateMessageText(message.text);
  const messageRef = doc(collection(db, 'conversations', chat.id, 'messages'));
  const preview = String(payload.type === 'text' ? payload.text : ({ image: 'Photo', file: 'Document', voice: 'Voice note', contact: 'Contact', meet: 'Akaora Meet' }[payload.type] || 'Message')).slice(0, 160);
  const batch = writeBatch(db);
  batch.set(messageRef, { ...message, clientId: messageRef.id });
  batch.update(doc(db, 'conversations', chat.id), {
    lastMessage: preview,
    lastMessageType: payload.type || 'text',
    lastMessageId: messageRef.id,
    lastSenderId: state.user.uid,
    updatedAt: serverTimestamp(),
    [`readAt.${state.user.uid}`]: serverTimestamp()
  });
  await batch.commit();
  return { id: messageRef.id, ...message };
}

function openMessageMenu(event, messageId) {
  event.stopPropagation();
  const message = state.messages.find((item) => item.id === messageId);
  if (!message) return;
  const mine = message.senderId === state.user.uid;
  const menu = $('#contextMenu');
  menu.innerHTML = `
    <button data-message-action="reply">${svg('reply')}Reply</button>
    <button data-message-action="react">${svg('smile')}React</button>
    ${message.text && !message.deleted ? `<button data-message-action="copy">${svg('copy')}Copy</button>` : ''}
    <button data-message-action="forward">${svg('forward')}Forward</button>
    ${mine && message.type === 'text' && !message.deleted ? `<button data-message-action="edit">${svg('edit')}Edit</button>` : ''}
    ${mine && !message.deleted ? `<button class="danger" data-message-action="delete">${svg('trash')}Delete</button>` : ''}`;
  const rect = event.currentTarget.getBoundingClientRect();
  positionFloating(menu, rect.left - 170, rect.bottom + 4, 190, 280);
  menu.classList.remove('hidden');
  $$('[data-message-action]', menu).forEach((button) => button.addEventListener('click', () => {
    handleMessageAction(button.dataset.messageAction, message);
    menu.classList.add('hidden');
  }));
}

async function handleMessageAction(action, message) {
  if (action === 'reply') {
    state.replying = message;
    $('#replyName').textContent = message.senderId === state.user.uid ? 'Replying to yourself' : `Replying to ${getProfile(message.senderId)?.displayName || 'user'}`;
    $('#replyText').textContent = message.text || message.fileName || 'Attachment';
    $('#replyBar').classList.remove('hidden');
    $('#messageInput').focus();
  } else if (action === 'copy') {
    await navigator.clipboard.writeText(message.text || '');
    showToast('Copied', 'Message copied to the clipboard.');
  } else if (action === 'edit') {
    state.editingId = message.id;
    $('#messageInput').value = message.text || '';
    $('#editBar').classList.remove('hidden');
    resizeComposer();
    $('#messageInput').focus();
  } else if (action === 'delete') {
    if (state.isGuest) {
      message.deleted = true;
      message.text = '';
      delete message.fileUrl;
      message.updatedAt = Date.now();
      persistGuestData();
      renderMessages($('#messageSearch').value);
    } else {
      await updateDoc(doc(db, 'conversations', state.activeChatId, 'messages', message.id), {
        deleted: true,
        text: '',
        fileUrl: deleteField(),
        updatedAt: serverTimestamp()
      }).catch((error) => showToast('Delete failed', authErrorMessage(error)));
    }
  } else if (action === 'react') {
    openReactionPicker(message);
  } else if (action === 'forward') {
    openForwardModal(message);
  }
}

function openReactionPicker(message) {
  const emojis = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '💜'];
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('smile')}</span><h2 id="modalTitle">React to message</h2><p>Choose one reaction.</p></div><div class="reaction-picker">${emojis.map((emoji) => `<button data-reaction="${emoji}">${emoji}</button>`).join('')}</div>`);
  $$('[data-reaction]').forEach((button) => button.addEventListener('click', async () => {
    const path = `reactions.${state.user.uid}`;
    const existing = message.reactions?.[state.user.uid];
    try {
      if (state.isGuest) {
        message.reactions ||= {};
        if (existing === button.dataset.reaction) delete message.reactions[state.user.uid];
        else message.reactions[state.user.uid] = button.dataset.reaction;
        message.updatedAt = Date.now();
        persistGuestData();
        renderMessages($('#messageSearch').value);
      } else {
        await updateDoc(doc(db, 'conversations', state.activeChatId, 'messages', message.id), {
          [path]: existing === button.dataset.reaction ? deleteField() : button.dataset.reaction,
          updatedAt: serverTimestamp()
        });
      }
      closeModal();
    } catch (error) { showToast('Reaction failed', authErrorMessage(error)); }
  }));
}

function openForwardModal(message) {
  const destinations = state.chats.filter((chat) => chat.id !== state.activeChatId && !getPrefs(chat.id).archived);
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('forward')}</span><h2 id="modalTitle">Forward message</h2><p>Select a destination conversation.</p></div><div class="modal-list">${destinations.length ? destinations.map((chat) => { const item = chatPresentation(chat); return `<button class="modal-user" data-forward-chat="${chat.id}">${avatar(item)}<div><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.status)}</small></div></button>`; }).join('') : '<p class="form-error">Create another conversation first.</p>'}</div>`);
  $$('[data-forward-chat]').forEach((button) => button.addEventListener('click', async () => {
    const target = getChat(button.dataset.forwardChat);
    try {
      await createMessage(target, {
        type: message.type,
        text: message.text,
        fileUrl: message.fileUrl,
        fileName: message.fileName,
        fileSize: message.fileSize,
        mimeType: message.mimeType,
        duration: message.duration,
        contactUid: message.contactUid,
        contactName: message.contactName,
        contactUsername: message.contactUsername,
        contactPhotoURL: message.contactPhotoURL,
        meetTitle: message.meetTitle,
        meetSubtitle: message.meetSubtitle,
        meetUrl: message.meetUrl
      });
      closeModal();
      showToast('Forwarded', `Message sent to ${chatPresentation(target).name}.`);
    } catch (error) { showToast('Forward failed', authErrorMessage(error)); }
  }));
}

async function searchUsername(identity) {
  const raw = String(identity || '').trim();
  if (!raw) throw new Error('Enter a username, email address or phone number.');
  if (state.isGuest) {
    const normalized = normalizeUsername(raw);
    if (!validUsername(normalized)) throw new Error('Enter a valid local @username.');
    if (normalized === state.profile.username) throw new Error('That is your own local username. Use Saved Messages for private notes.');
    const profile = [...state.profiles.values()].find((item) => item.username === normalized || item.usernameLower === normalized);
    if (!profile) throw new Error(`No local contact found with @${normalized}. Create the contact by name first.`);
    return profile;
  }
  const result = await findUserIdentity({ query: raw });
  const profile = result?.data?.profile;
  if (!profile?.uid) throw new Error('No matching user was found.');
  if (profile.uid === state.user.uid) throw new Error('That is your own account. Use Saved Messages for private notes.');
  const normalizedProfile = { id: profile.uid, ...profile };
  state.profiles.set(profile.uid, normalizedProfile);
  return normalizedProfile;
}

async function searchAndStart(username) {
  try { const profile = await searchUsername(username); await startDirectChat(profile.uid); }
  catch (error) { showToast('User not found', authErrorMessage(error)); }
}

async function startDirectChat(otherUid) {
  const ids = [state.user.uid, otherUid].sort();
  const chatId = `direct_${ids.join('_')}`;
  if (state.isGuest) {
    let chat = getChat(chatId);
    if (!chat) {
      const now = Date.now();
      chat = {
        id: chatId,
        type: 'direct',
        memberIds: ids,
        createdBy: state.user.uid,
        lastMessage: '',
        lastMessageType: 'text',
        lastSenderId: state.user.uid,
        readAt: { [state.user.uid]: now },
        createdAt: now,
        updatedAt: now,
        localOnly: true
      };
      state.chats.push(chat);
      state.guestData.messages[chatId] ||= [];
      persistGuestData();
    }
    closeModal();
    setSection('chats');
    renderChatList();
    await openChat(chatId);
    return;
  }
  const refDoc = doc(db, 'conversations', chatId);
  await runTransaction(db, async (transaction) => {
    const existing = await transaction.get(refDoc);
    if (existing.exists()) return;
    transaction.set(refDoc, {
      type: 'direct',
      memberIds: ids,
      createdBy: state.user.uid,
      lastMessage: '',
      lastMessageType: 'text',
      lastMessageId: '',
      lastSenderId: state.user.uid,
      readAt: { [state.user.uid]: serverTimestamp() },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });
  closeModal();
  setSection('chats');
  await waitForChat(chatId);
  openChat(chatId);
}

function waitForChat(chatId, timeout = 5000) {
  return new Promise((resolve) => {
    if (getChat(chatId)) return resolve();
    const started = Date.now();
    const timer = setInterval(() => {
      if (getChat(chatId) || Date.now() - started > timeout) {
        clearInterval(timer);
        resolve();
      }
    }, 100);
  });
}

function createLocalContact(displayName, requestedUsername = '') {
  const name = String(displayName || '').trim();
  if (name.length < 2) throw new Error('Enter at least 2 characters for the contact name.');
  let username = normalizeUsername(requestedUsername);
  if (username && !validUsername(username)) throw new Error('Local username must contain 3–24 letters, numbers or underscores.');
  if (!username) username = guestUsernameFromName(name);
  if (username === state.profile?.username) throw new Error('Choose a different local username from your own profile.');
  const existing = [...state.profiles.values()].find((profile) => profile.username === username);
  if (existing) return existing;
  const uid = `local_contact_${cryptoId()}`;
  const profile = {
    uid,
    id: uid,
    displayName: name,
    username,
    usernameLower: username,
    about: 'Local contact',
    photoURL: '',
    online: false,
    lastSeen: 0,
    localOnly: true
  };
  state.profiles.set(uid, profile);
  persistGuestData();
  return profile;
}

function openNewChatModal() {
  if (state.isGuest) {
    showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('userPlus')}</span><h2 id="modalTitle">Create local contact</h2><p>Add a name to create a browser-only contact and conversation.</p></div><form id="newLocalChatForm" class="modal-form"><label>Contact name<input class="modal-input" name="displayName" placeholder="Contact name" maxlength="50" required></label><label>Local username <small>(optional)</small><span class="username-field"><b>@</b><input class="modal-input" name="username" placeholder="generated_from_name" maxlength="24"></span></label><p class="local-contact-note">This does not invite or notify a real person. It creates a local contact on this browser.</p><div id="newChatError" class="form-error"></div><button class="primary-button full-width" type="submit">Create contact and chat</button></form>`);
    $('#newLocalChatForm').onsubmit = async (event) => {
      event.preventDefault();
      const button = event.currentTarget.querySelector('button[type="submit"]');
      const form = new FormData(event.currentTarget);
      $('#newChatError').textContent = '';
      setBusy(button, true, 'Creating…');
      try {
        const profile = createLocalContact(form.get('displayName'), form.get('username'));
        await startDirectChat(profile.uid);
      } catch (error) { $('#newChatError').textContent = authErrorMessage(error); }
      finally { setBusy(button, false); }
    };
    return;
  }
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('message')}</span><h2 id="modalTitle">Find people</h2><p>Search by exact @username, verified email address or connected phone number.</p></div><form id="newChatForm" class="modal-form"><label>Username, email or phone<input class="modal-input" name="identity" placeholder="@username, name@example.com or +919876543210" autocomplete="off" required></label><small class="privacy-note">Email and phone search works only when that user has verified and enabled discovery.</small><div id="newChatError" class="form-error"></div><button class="primary-button full-width" type="submit">Find user</button></form>`);
  $('#newChatForm').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const identity = new FormData(event.currentTarget).get('identity');
    $('#newChatError').textContent = '';
    setBusy(button, true, 'Searching…');
    try {
      const profile = await searchUsername(identity);
      $('#modalBody').innerHTML = `<div class="modal-heading">${avatar(profile, 'lg')}<h2 id="modalTitle">${escapeHtml(profile.displayName)}</h2><p>@${escapeHtml(profile.username)} · ${escapeHtml(profile.about || 'Akaora Messenger user')}</p></div><button id="confirmNewChat" class="primary-button full-width">Start chat</button>`;
      $('#confirmNewChat').onclick = () => startDirectChat(profile.uid).catch((error) => showToast('Could not start chat', authErrorMessage(error)));
    } catch (error) { $('#newChatError').textContent = authErrorMessage(error); }
    finally { setBusy(button, false); }
  };
}

function openCreateGroupModal() {
  if (state.isGuest) {
    const contacts = [...state.profiles.values()].filter((profile) => profile.localOnly);
    showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('group')}</span><h2 id="modalTitle">Create local group</h2><p>Select local contacts. The group stays in this browser.</p></div><form id="localGroupForm" class="modal-form"><label>Group name<input class="modal-input" name="name" required placeholder="Project team" maxlength="60"></label>${contacts.length ? `<div class="guest-contact-grid">${contacts.map((profile) => `<label class="guest-contact-chip"><input type="checkbox" name="member" value="${profile.uid}">${avatar(profile)}<span><strong>${escapeHtml(profile.displayName)}</strong><small>@${escapeHtml(profile.username)}</small></span></label>`).join('')}</div>` : '<div class="guest-warning">Create at least one local contact before creating a group.</div>'}<div id="groupError" class="form-error"></div><button class="primary-button full-width" type="submit" ${contacts.length ? '' : 'disabled'}>Create local group</button></form>`);
    $('#localGroupForm').onsubmit = async (event) => {
      event.preventDefault();
      const button = event.currentTarget.querySelector('button[type="submit"]');
      const form = new FormData(event.currentTarget);
      const title = String(form.get('name') || '').trim();
      const selected = form.getAll('member').map(String);
      $('#groupError').textContent = '';
      if (title.length < 2) return void ($('#groupError').textContent = 'Enter a group name.');
      if (!selected.length) return void ($('#groupError').textContent = 'Select at least one local contact.');
      setBusy(button, true, 'Creating group…');
      try {
        const now = Date.now();
        const id = `local_group_${cryptoId()}`;
        const chat = {
          id,
          type: 'group',
          title,
          memberIds: [state.user.uid, ...selected],
          createdBy: state.user.uid,
          lastMessage: 'Group created',
          lastMessageType: 'text',
          lastMessageId: '',
          lastSenderId: state.user.uid,
          readAt: { [state.user.uid]: now },
          createdAt: now,
          updatedAt: now,
          localOnly: true
        };
        state.chats.push(chat);
        state.guestData.messages[id] = [{
          id: `local_message_${cryptoId()}`,
          senderId: state.user.uid,
          senderName: state.profile.displayName,
          type: 'text',
          text: `${title} was created.`,
          createdAt: now,
          updatedAt: now,
          reactions: {},
          deleted: false,
          edited: false
        }];
        persistGuestData();
        closeModal();
        setSection('chats');
        renderChatList();
        await openChat(id);
      } catch (error) { $('#groupError').textContent = authErrorMessage(error); }
      finally { setBusy(button, false); }
    };
    return;
  }

  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('group')}</span><h2 id="modalTitle">Create group</h2><p>Add participants using comma-separated @usernames.</p></div><form id="groupForm" class="modal-form"><label>Group name<input class="modal-input" name="name" required placeholder="Project team" maxlength="60"></label><label>Participant usernames<textarea name="usernames" placeholder="@aman, @riya, @danish" required></textarea></label><div id="groupError" class="form-error"></div><button class="primary-button full-width" type="submit">Create group</button></form>`);
  $('#groupForm').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const form = new FormData(event.currentTarget);
    const title = String(form.get('name') || '').trim();
    const handles = [...new Set(String(form.get('usernames') || '').split(/[\s,]+/).map(normalizeUsername).filter(Boolean))];
    $('#groupError').textContent = '';
    if (title.length < 2) return void ($('#groupError').textContent = 'Enter a group name.');
    if (!handles.length) return void ($('#groupError').textContent = 'Add at least one participant username.');
    if (handles.length > 49) return void ($('#groupError').textContent = 'This version supports up to 50 group members.');
    setBusy(button, true, 'Creating group…');
    try {
      const profiles = await Promise.all(handles.map(searchUsername));
      const uniqueProfiles = [...new Map(profiles.filter((profile) => profile.uid !== state.user.uid).map((profile) => [profile.uid, profile])).values()];
      if (!uniqueProfiles.length) throw new Error('Add at least one username other than your own.');
      const memberIds = [state.user.uid, ...uniqueProfiles.map((profile) => profile.uid)];
      const refDoc = doc(collection(db, 'conversations'));
      const messageRef = doc(collection(db, 'conversations', refDoc.id, 'messages'));
      const batch = writeBatch(db);
      batch.set(refDoc, {
        type: 'group', title, memberIds, createdBy: state.user.uid,
        lastMessage: 'Group created', lastMessageType: 'text', lastMessageId: messageRef.id, lastSenderId: state.user.uid,
        readAt: { [state.user.uid]: serverTimestamp() }, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
      batch.set(messageRef, {
        senderId: state.user.uid, type: 'text', text: `${title} was created.`, clientId: messageRef.id,
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(), reactions: {}, deleted: false, edited: false
      });
      await batch.commit();
      closeModal();
      setSection('chats');
      await waitForChat(refDoc.id);
      openChat(refDoc.id);
    } catch (error) { $('#groupError').textContent = authErrorMessage(error); }
    finally { setBusy(button, false); }
  };
}

async function refreshCurrentProfile() {
  if (state.isGuest) return state.profile;
  const user = auth.currentUser || state.user;
  if (!user) throw new Error('Your session has expired. Please sign in again.');
  const snap = await getDoc(doc(db, 'users', user.uid));
  if (snap.exists()) {
    state.profile = { id: user.uid, uid: user.uid, ...snap.data() };
    return state.profile;
  }
  return null;
}

async function openProfileModal() {
  try {
    if (!state.isGuest) await refreshCurrentProfile();
  } catch (error) {
    console.warn('Could not refresh profile before editing', error);
  }

  const authUser = auth.currentUser || state.user || {};
  const fallbackName = authUser.displayName || authUser.email?.split('@')[0] || 'Akaora User';
  const fallbackUsername = normalizeUsername(
    state.profile?.username || state.profile?.usernameLower || authUser.email?.split('@')[0] || fallbackName
  ).slice(0, 24);
  const profile = {
    uid: authUser.uid || state.profile?.uid || state.profile?.id || '',
    displayName: state.profile?.displayName || fallbackName,
    username: state.profile?.username || state.profile?.usernameLower || fallbackUsername,
    usernameLower: state.profile?.usernameLower || state.profile?.username || fallbackUsername,
    about: state.profile?.about || 'Available on Akaora Messenger',
    photoURL: state.profile?.photoURL || authUser.photoURL || '',
    online: state.profile?.online ?? true
  };
  state.profile = { ...state.profile, ...profile };

  const description = state.isGuest
    ? 'This name and local username exist only in this browser.'
    : 'Update your public name, unique username and profile information.';

  showModal(`<div class="modal-heading">${avatar(profile, 'lg')}<h2 id="modalTitle">Edit profile</h2><p>${escapeHtml(description)}</p></div><form id="profileForm" class="modal-form" novalidate><label>Full name<input class="modal-input" name="displayName" value="${escapeHtml(profile.displayName)}" maxlength="80" autocomplete="name" required></label><label>${state.isGuest ? 'Local username' : 'Username'}<span class="username-field"><b>@</b><input class="modal-input" name="username" value="${escapeHtml(profile.username)}" required minlength="3" maxlength="24" autocomplete="username" autocapitalize="none" spellcheck="false"></span><small>3–24 lowercase letters, numbers or underscores.</small></label><label>About<textarea name="about" maxlength="240">${escapeHtml(profile.about)}</textarea><small><span id="profileAboutCount">${profile.about.length}</span>/240</small></label>${state.isGuest ? '' : `<label>Profile photo URL <small>(optional)</small><input class="modal-input" name="photoURL" type="url" value="${escapeHtml(profile.photoURL)}" maxlength="2048" placeholder="https://example.com/photo.jpg"></label>`}<div id="profileError" class="form-error" role="alert"></div><button class="primary-button full-width" type="submit">Save profile</button></form>`);

  const profileForm = $('#profileForm');
  const aboutField = profileForm.elements.about;
  aboutField.addEventListener('input', () => { $('#profileAboutCount').textContent = String(aboutField.value.length); });

  profileForm.onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    const form = new FormData(event.currentTarget);
    const displayName = String(form.get('displayName') || '').trim().replace(/\s+/g, ' ');
    const username = normalizeUsername(String(form.get('username') || ''));
    const about = String(form.get('about') || '').trim().slice(0, 240);
    const photoURL = state.isGuest ? '' : String(form.get('photoURL') || '').trim();
    const errorBox = $('#profileError');
    errorBox.textContent = '';

    if (displayName.length < 2 || displayName.length > 80) return void (errorBox.textContent = 'Name must contain 2–80 characters.');
    if (!validUsername(username)) return void (errorBox.textContent = 'Username must contain 3–24 lowercase letters, numbers or underscores.');
    if (photoURL && !/^https:\/\//i.test(photoURL)) return void (errorBox.textContent = 'Profile photo URL must start with https://.');
    if (state.isGuest && [...state.profiles.values()].some((item) => item.uid !== state.profile.uid && normalizeUsername(item.username) === username)) return void (errorBox.textContent = 'That local username is already used by a contact.');

    setBusy(button, true, 'Saving profile…');
    [...profileForm.elements].forEach((element) => { if (element !== button) element.disabled = true; });
    try {
      if (state.isGuest) {
        state.profile = { ...state.profile, displayName, username, usernameLower: username, about, updatedAt: Date.now() };
        state.user = { ...state.user, displayName };
        persistGuestData();
      } else {
        const user = auth.currentUser || state.user;
        if (!user) throw new Error('Your session has expired. Please sign in again.');
        await claimUsername(user, username, { displayName, about, photoURL });
        await updateProfile(user, { displayName, photoURL: photoURL || null });
        await user.reload();
        state.user = auth.currentUser || user;
        const updated = await refreshCurrentProfile();
        if (!updated) throw new Error('The profile was saved but could not be reloaded. Please refresh the app.');
      }

      $('#profileInitials').textContent = initials(state.profile.displayName);
      closeModal();
      renderCurrentSection();
      renderChatHeader();
      renderDetails();
      showToast('Profile updated', state.isGuest ? 'Your local profile was saved on this browser.' : `Your public username is @${username}.`);
    } catch (error) {
      console.error('Profile update failed', error);
      errorBox.textContent = authErrorMessage(error);
    } finally {
      if (document.body.contains(profileForm)) {
        [...profileForm.elements].forEach((element) => { element.disabled = false; });
        setBusy(button, false);
      }
    }
  };

  requestAnimationFrame(() => profileForm.elements.displayName?.focus());
}

function renderDetails() {
  const chat = getChat();
  if (!chat) { $('#detailsContent').innerHTML = ''; return; }
  const presentation = chatPresentation(chat);
  const prefs = getPrefs(chat.id);
  const members = (chat.memberIds || []).map(getProfile).filter(Boolean);
  $('#detailsContent').innerHTML = `<section class="detail-profile">${avatar(presentation, 'lg')}<h3>${escapeHtml(presentation.name)}</h3><p>${escapeHtml(presentation.status)}</p><div class="detail-actions"><button data-detail="message">${svg('message')}Message</button>${chat.type === 'direct' && !state.isGuest ? `<button data-detail="call">${svg('phone')}Call</button>` : ''}<button data-detail="search">${svg('search')}Search</button></div></section><section class="detail-section"><h4>${chat.type === 'group' ? 'Group information' : 'Contact information'}</h4>${chat.type === 'direct' ? `<div class="detail-row"><span>${svg('users')}</span><div><strong>Username</strong><small>@${escapeHtml(presentation.username || '')}</small></div></div><div class="detail-row"><span>${svg('info')}</span><div><strong>About</strong><small>${escapeHtml(presentation.about || 'Akaora Messenger user')}</small></div></div>` : members.map((member) => `<div class="detail-row"><span>${avatar(member)}</span><div><strong>${escapeHtml(member.displayName)}</strong><small>@${escapeHtml(member.username || '')}</small></div></div>`).join('')}</section><section class="detail-section"><div class="setting-row"><div><strong>Mute notifications</strong><small>Pause local alerts for this chat</small></div><button class="switch ${prefs.muted ? 'on' : ''}" data-chat-setting="muted"></button></div><div class="setting-row"><div><strong>Pin conversation</strong><small>Keep this chat at the top</small></div><button class="switch ${prefs.pinned ? 'on' : ''}" data-chat-setting="pinned"></button></div><div class="setting-row"><div><strong>Archive chat</strong><small>Hide from the main conversation list</small></div><button class="switch ${prefs.archived ? 'on' : ''}" data-chat-setting="archived"></button></div></section>`;
  $$('[data-chat-setting]').forEach((button) => button.addEventListener('click', () => updatePrefs(chat.id, { [button.dataset.chatSetting]: !getPrefs(chat.id)[button.dataset.chatSetting] })));
  $('[data-detail="search"]')?.addEventListener('click', () => toggleMessageSearch(true));
  $('[data-detail="call"]')?.addEventListener('click', () => startCall('voice'));
  $('[data-detail="message"]')?.addEventListener('click', () => $('#messageInput').focus());
}

function openChatMenu(event) {
  const chat = getChat();
  if (!chat) return;
  const prefs = getPrefs(chat.id);
  const menu = $('#contextMenu');
  menu.innerHTML = `<button data-chat-action="pin">${svg('pin')}${prefs.pinned ? 'Unpin' : 'Pin'} chat</button><button data-chat-action="mute">${svg('mute')}${prefs.muted ? 'Unmute' : 'Mute'} notifications</button><button data-chat-action="archive">${svg('archive')}${prefs.archived ? 'Unarchive' : 'Archive'} chat</button>`;
  const rect = event.currentTarget.getBoundingClientRect();
  positionFloating(menu, rect.left - 160, rect.bottom + 4, 190, 210);
  menu.classList.remove('hidden');
  $$('[data-chat-action]', menu).forEach((button) => button.addEventListener('click', () => {
    const action = button.dataset.chatAction;
    updatePrefs(chat.id, { [action === 'pin' ? 'pinned' : action === 'mute' ? 'muted' : 'archived']: !prefs[action === 'pin' ? 'pinned' : action === 'mute' ? 'muted' : 'archived'] });
    menu.classList.add('hidden');
  }));
}

const DOCUMENT_MIME_TYPES = new Set([
  'application/pdf', 'text/plain', 'text/csv', 'application/rtf', 'application/json', 'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint'
]);

const EXTENSION_MIME_TYPES = {
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', rtf: 'application/rtf', json: 'application/json', zip: 'application/zip',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};

function normalizedMimeType(file) {
  if (file.type) return file.type.toLowerCase();
  const extension = file.name.split('.').pop()?.toLowerCase();
  return EXTENSION_MIME_TYPES[extension] || 'application/octet-stream';
}

function validateCloudFile(file, kind) {
  const mimeType = normalizedMimeType(file);
  if (kind === 'image') {
    if (!mimeType.startsWith('image/')) throw new Error('Select a valid image file.');
    if (file.size > 10 * 1024 * 1024) throw new Error('Images are limited to 10 MB.');
  } else {
    if (!DOCUMENT_MIME_TYPES.has(mimeType)) throw new Error('This document type is not allowed. Use PDF, Office, text, CSV, JSON, RTF or ZIP.');
    if (file.size > 25 * 1024 * 1024) throw new Error('Documents are limited to 25 MB.');
  }
  return mimeType;
}

async function uploadAttachment(file, kind) {
  const chat = getChat();
  if (!chat || !file) return;
  if (state.isGuest) {
    const maxLocalSize = 1024 * 1024;
    if (file.size > maxLocalSize) return showToast('File too large for local mode', 'Guest files are limited to 1 MB because they are stored in browser storage.');
    $('#uploadBar').classList.remove('hidden');
    $('#uploadLabel').textContent = `Saving ${file.name} locally`;
    $('#uploadProgress').value = 35;
    try {
      const fileUrl = await readFileAsDataUrl(file);
      $('#uploadProgress').value = 85;
      await createMessage(chat, {
        type: kind,
        fileUrl,
        fileName: file.name,
        fileSize: formatBytes(file.size),
        mimeType: file.type
      });
      $('#uploadProgress').value = 100;
      showToast('Saved locally', `${file.name} was added to this browser-only chat.`);
    } catch (error) {
      showToast('Local file failed', error.message || 'Browser storage may be full.');
    } finally {
      setTimeout(() => $('#uploadBar').classList.add('hidden'), 250);
    }
    return;
  }
  let mimeType;
  try { mimeType = validateCloudFile(file, kind); }
  catch (error) { return showToast('Upload blocked', error.message); }
  const path = `chat-files/${chat.id}/${state.user.uid}/${Date.now()}-${cryptoId().slice(0, 8)}-${safeFilename(file.name)}`;
  const upload = uploadBytesResumable(ref(storage, path), file, { contentType: mimeType });
  $('#uploadBar').classList.remove('hidden');
  $('#uploadLabel').textContent = `Uploading ${file.name}`;
  $('#uploadProgress').value = 0;

  return new Promise((resolve, reject) => {
    upload.on('state_changed', (snapshot) => {
      $('#uploadProgress').value = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100);
    }, (error) => {
      $('#uploadBar').classList.add('hidden');
      showToast('Upload failed', authErrorMessage(error));
      reject(error);
    }, async () => {
      try {
        const fileUrl = await getDownloadURL(upload.snapshot.ref);
        await createMessage(chat, {
          type: kind,
          fileUrl,
          fileName: file.name,
          fileSize: formatBytes(file.size),
          mimeType
        });
        $('#uploadBar').classList.add('hidden');
        showToast('Upload complete', `${file.name} was sent.`);
        resolve();
      } catch (error) {
        $('#uploadBar').classList.add('hidden');
        reject(error);
      }
    });
  });
}

function handleAttachment(type) {
  $('#attachmentMenu').classList.add('hidden');
  if (!getChat()) return;
  if (type === 'image') $('#imagePicker').click();
  else if (type === 'file') $('#filePicker').click();
  else if (type === 'contact') openContactShareModal();
  else if (type === 'meet') openMeetModal();
}

function openContactShareModal() {
  if (state.isGuest) {
    const contacts = [...state.profiles.values()].filter((profile) => profile.localOnly);
    showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('userPlus')}</span><h2 id="modalTitle">Share local contact</h2><p>Select a browser-only contact.</p></div><div class="modal-list">${contacts.length ? contacts.map((profile) => `<button class="modal-user" data-share-local-contact="${profile.uid}">${avatar(profile)}<div><strong>${escapeHtml(profile.displayName)}</strong><small>@${escapeHtml(profile.username)} · Local contact</small></div></button>`).join('') : '<div class="guest-warning">Create a local contact first.</div>'}</div>`);
    $$('[data-share-local-contact]').forEach((button) => button.addEventListener('click', async () => {
      const profile = getProfile(button.dataset.shareLocalContact);
      await createMessage(getChat(), {
        type: 'contact',
        contactUid: profile.uid,
        contactName: profile.displayName,
        contactUsername: profile.username,
        contactPhotoURL: profile.photoURL || ''
      });
      closeModal();
    }));
    return;
  }
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('userPlus')}</span><h2 id="modalTitle">Share contact</h2><p>Enter the exact @username to share.</p></div><form id="shareContactForm" class="modal-form"><label>Username<span class="username-field"><b>@</b><input class="modal-input" name="username" required></span></label><div id="shareContactError" class="form-error"></div><button class="primary-button full-width" type="submit">Share contact</button></form>`);
  $('#shareContactForm').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    setBusy(button, true, 'Finding…');
    try {
      const profile = await searchUsername(new FormData(event.currentTarget).get('username'));
      await createMessage(getChat(), {
        type: 'contact', contactUid: profile.uid, contactName: profile.displayName,
        contactUsername: profile.username, contactPhotoURL: profile.photoURL || ''
      });
      closeModal();
    } catch (error) { $('#shareContactError').textContent = authErrorMessage(error); }
    finally { setBusy(button, false); }
  };
}

function openMeetModal() {
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('video')}</span><h2 id="modalTitle">Create Akaora Meet link</h2><p>Create a shareable meeting invitation card.</p></div><form id="meetForm" class="modal-form"><label>Meeting title<input class="modal-input" name="title" value="Akaora Meet" required></label><label>Schedule note<input class="modal-input" name="subtitle" placeholder="Today · 5:00 PM"></label><button class="primary-button full-width" type="submit">Share invitation</button></form>`);
  $('#meetForm').onsubmit = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const code = cryptoId().replaceAll('-', '').slice(0, 12);
    const meetUrl = `${location.origin}${location.pathname}?meet=${code}`;
    await createMessage(getChat(), { type: 'meet', meetTitle: String(form.get('title')), meetSubtitle: String(form.get('subtitle') || 'Join when ready'), meetUrl });
    closeModal();
  };
}

async function toggleVoiceRecording() {
  if (state.mediaRecorder?.state === 'recording') {
    state.mediaRecorder.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return showToast('Voice recording unavailable', 'Use a modern browser on HTTPS or localhost.');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    state.mediaRecorder = recorder;
    state.recordedChunks = [];
    state.recordingStartedAt = Date.now();
    recorder.ondataavailable = (event) => { if (event.data.size) state.recordedChunks.push(event.data); };
    recorder.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop());
      $('#voiceRecordButton').classList.remove('recording');
      $('#voiceRecordButton').innerHTML = svg('mic');
      const duration = Math.max(1, Math.round((Date.now() - state.recordingStartedAt) / 1000));
      const blob = new Blob(state.recordedChunks, { type: recorder.mimeType || 'audio/webm' });
      const file = new File([blob], `voice-${Date.now()}.webm`, { type: blob.type });
      try {
        const chat = getChat();
        if (state.isGuest) {
          if (file.size > 768 * 1024) throw new Error('The local voice note is too large. Record a shorter note.');
          $('#uploadBar').classList.remove('hidden');
          $('#uploadLabel').textContent = 'Saving voice note locally';
          $('#uploadProgress').value = 45;
          const fileUrl = await readFileAsDataUrl(file);
          await createMessage(chat, { type: 'voice', fileUrl, fileName: file.name, fileSize: formatBytes(file.size), mimeType: file.type, duration });
          $('#uploadProgress').value = 100;
          setTimeout(() => $('#uploadBar').classList.add('hidden'), 250);
        } else {
          if (file.size > 15 * 1024 * 1024) throw new Error('Voice notes must be smaller than 15 MB.');
          const path = `chat-files/${chat.id}/${state.user.uid}/${Date.now()}-${cryptoId().slice(0, 8)}-${safeFilename(file.name)}`;
          const upload = uploadBytesResumable(ref(storage, path), file, { contentType: file.type });
          $('#uploadBar').classList.remove('hidden');
          $('#uploadLabel').textContent = 'Uploading voice note';
          upload.on('state_changed', (snapshot) => { $('#uploadProgress').value = Math.round(snapshot.bytesTransferred / snapshot.totalBytes * 100); }, (error) => {
            $('#uploadBar').classList.add('hidden');
            showToast('Voice upload failed', authErrorMessage(error));
          }, async () => {
            try {
              const fileUrl = await getDownloadURL(upload.snapshot.ref);
              await createMessage(chat, { type: 'voice', fileUrl, fileName: file.name, fileSize: formatBytes(file.size), mimeType: file.type, duration });
            } catch (error) {
              showToast('Voice message failed', authErrorMessage(error));
            } finally {
              $('#uploadBar').classList.add('hidden');
            }
          });
        }
      } catch (error) { showToast('Voice note failed', authErrorMessage(error)); }
      state.mediaRecorder = null;
    };
    recorder.start();
    $('#voiceRecordButton').classList.add('recording');
    $('#voiceRecordButton').innerHTML = svg('stop');
    showToast('Recording voice note', 'Tap the microphone button again to send.');
  } catch (error) { showToast('Microphone unavailable', authErrorMessage(error)); }
}

function toggleAudio(button) {
  const audio = $('audio', button);
  const icon = $('.voice-play', button);
  if (!audio) return;
  if (audio.paused) {
    $$('audio').forEach((item) => { if (item !== audio) item.pause(); });
    audio.play().catch((error) => showToast('Playback failed', error.message));
    icon.innerHTML = svg('pause');
    audio.onended = () => { icon.innerHTML = svg('play'); };
  } else {
    audio.pause();
    icon.innerHTML = svg('play');
  }
}

function toggleMessageSearch(force) {
  const bar = $('#messageSearchBar');
  const open = force ?? bar.classList.contains('hidden');
  bar.classList.toggle('hidden', !open);
  if (open) $('#messageSearch').focus();
  else { $('#messageSearch').value = ''; renderMessages(); }
}

function resizeComposer() {
  const input = $('#messageInput');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
}

function toggleDetails() {
  $('#appView').classList.toggle('details-open');
}

async function startCall(type) {
  const chat = getChat();
  if (state.isGuest) {
    showToast('Connected account required', 'Local guest contacts are not real remote users. Create an account to make calls.');
    return;
  }
  if (!chat || chat.type !== 'direct') return showToast('Direct calls only', 'Open a one-to-one conversation to start a call.');
  if (state.currentCall) return;
  const recipientId = chat.memberIds.find((uid) => uid !== state.user.uid);
  const recipient = getProfile(recipientId);
  if (!callPermissionAllowed(recipient)) return showToast('Call not allowed', 'This call is blocked by privacy or contact settings.');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: type === 'video' ? { facingMode: 'user' } : false });
    const pc = createPeerConnection();
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    const callRef = doc(collection(db, 'calls'));
    state.currentCall = { id: callRef.id, callRef, pc, localStream: stream, remoteStream: new MediaStream(), type, role: 'caller', candidateUnsubs: [] };
    pc.ontrack = (event) => event.streams[0].getTracks().forEach((track) => state.currentCall.remoteStream.addTrack(track));
    pc.onicecandidate = (event) => { if (event.candidate) addDoc(collection(callRef, 'callerCandidates'), event.candidate.toJSON()).catch(console.error); };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await setDoc(callRef, {
      conversationId: chat.id, callerId: state.user.uid, callerName: state.profile.displayName,
      recipientId, participantIds: [state.user.uid, recipientId], type, status: 'ringing',
      offer: { type: offer.type, sdp: offer.sdp }, createdAt: serverTimestamp()
    });
    listenCallAsCaller(callRef);
    state.currentCall.ringTimeout = setTimeout(async () => {
      if (!state.currentCall || state.currentCall.id !== callRef.id) return;
      await updateDoc(callRef, { status: 'missed', endedAt: serverTimestamp() }).catch(() => {});
      showToast('No answer', 'The recipient did not answer the call.');
      cleanupCall(true);
    }, 45000);
    showActiveCallModal(recipient, type, 'Calling…');
  } catch (error) {
    cleanupCall(false);
    showToast('Call could not start', error.message || authErrorMessage(error));
  }
}

function createPeerConnection() {
  const configuredTurn = window.AKAORA_TURN_CONFIG;
  const iceServers = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    ...(configuredTurn?.urls ? [{ urls: configuredTurn.urls, username: configuredTurn.username || '', credential: configuredTurn.credential || '' }] : [])
  ];
  const pc = new RTCPeerConnection({ iceServers, iceCandidatePoolSize: 10 });
  pc.onconnectionstatechange = () => handleCallConnectionState(pc.connectionState);
  pc.oniceconnectionstatechange = () => updateNetworkQuality(pc.iceConnectionState);
  return pc;
}

function callPermissionAllowed(profile) {
  if (!profile || !state.profile) return true;
  const myBlocked = state.profile.blockedUserIds || [];
  const theirBlocked = profile.blockedUserIds || [];
  return !myBlocked.includes(profile.uid) && !theirBlocked.includes(state.user.uid) && profile.allowCalls !== false;
}

function handleCallConnectionState(connectionState) {
  if (!state.currentCall) return;
  if (connectionState === 'connected') updateCallStatus('Connected');
  if (connectionState === 'disconnected') {
    updateCallStatus('Reconnecting…');
    state.currentCall.reconnectTimer = setTimeout(() => {
      if (state.currentCall?.pc?.connectionState === 'disconnected') restartIceForCurrentCall();
    }, 2500);
  }
  if (connectionState === 'failed') {
    updateCallStatus('Connection lost');
    restartIceForCurrentCall();
  }
}

async function restartIceForCurrentCall() {
  const call = state.currentCall;
  if (!call || call.role !== 'caller') return;
  try {
    call.pc.restartIce?.();
    const offer = await call.pc.createOffer({ iceRestart: true });
    await call.pc.setLocalDescription(offer);
    await updateDoc(call.callRef, { offer: { type: offer.type, sdp: offer.sdp }, iceRestartedAt: serverTimestamp() });
    updateCallStatus('Reconnecting…');
  } catch (error) {
    console.warn('ICE restart failed', error);
  }
}

function updateNetworkQuality(stateName = '') {
  const badge = $('#callQuality');
  if (!badge) return;
  badge.classList.remove('poor', 'fair');
  let label = 'Good network';
  if (['checking', 'disconnected'].includes(stateName)) { label = 'Unstable network'; badge.classList.add('fair'); }
  if (['failed', 'closed'].includes(stateName)) { label = 'Poor network'; badge.classList.add('poor'); }
  badge.lastChild.textContent = label;
}

async function populateCallDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const fill = (selector, kind) => {
    const select = $(selector); if (!select) return;
    const current = select.value;
    const items = devices.filter((d) => d.kind === kind);
    select.innerHTML = items.map((d, i) => `<option value="${escapeHtml(d.deviceId)}">${escapeHtml(d.label || `${kind === 'audioinput' ? 'Microphone' : kind === 'audiooutput' ? 'Speaker' : 'Camera'} ${i + 1}`)}</option>`).join('');
    if (items.some((d) => d.deviceId === current)) select.value = current;
  };
  fill('#callMicSelect', 'audioinput'); fill('#callSpeakerSelect', 'audiooutput'); fill('#callCameraSelect', 'videoinput');
}

async function switchInputDevice(kind, deviceId) {
  const call = state.currentCall; if (!call || !deviceId) return;
  const constraints = kind === 'audio' ? { audio: { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false } : { audio: false, video: { deviceId: { exact: deviceId } } };
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  const newTrack = kind === 'audio' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
  const oldTrack = kind === 'audio' ? call.localStream.getAudioTracks()[0] : call.localStream.getVideoTracks()[0];
  const sender = call.pc.getSenders().find((item) => item.track?.kind === kind);
  await sender?.replaceTrack(newTrack);
  if (oldTrack) { call.localStream.removeTrack(oldTrack); oldTrack.stop(); }
  call.localStream.addTrack(newTrack);
  $('#localVideo').srcObject = call.localStream;
}

async function startScreenShare() {
  const call = state.currentCall;
  if (!call || !navigator.mediaDevices?.getDisplayMedia) return showToast('Screen sharing unavailable', 'Your browser does not support screen sharing.');
  try {
    const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    const track = screen.getVideoTracks()[0];
    const sender = call.pc.getSenders().find((item) => item.track?.kind === 'video');
    if (!sender) return showToast('Start a video call first', 'Screen sharing requires a video sender.');
    call.cameraTrack = call.localStream.getVideoTracks()[0];
    await sender.replaceTrack(track);
    call.screenTrack = track;
    $('#localVideo').srcObject = screen;
    $('.call-video-stage')?.classList.add('screen-sharing');
    $('#shareScreenButton')?.classList.add('active');
    track.onended = stopScreenShare;
  } catch (error) { if (error.name !== 'NotAllowedError') showToast('Screen sharing failed', error.message); }
}

async function stopScreenShare() {
  const call = state.currentCall; if (!call?.screenTrack) return;
  const sender = call.pc.getSenders().find((item) => item.track?.kind === 'video');
  if (call.cameraTrack) await sender?.replaceTrack(call.cameraTrack);
  call.screenTrack.stop(); call.screenTrack = null;
  $('#localVideo').srcObject = call.localStream;
  $('.call-video-stage')?.classList.remove('screen-sharing');
  $('#shareScreenButton')?.classList.remove('active');
}


function listenCallAsCaller(callRef) {
  const callUnsub = onSnapshot(callRef, async (snapshot) => {
    if (!snapshot.exists() || !state.currentCall) return;
    const data = snapshot.data();
    if (data.answer && !state.currentCall.pc.currentRemoteDescription) await state.currentCall.pc.setRemoteDescription(new RTCSessionDescription(data.answer));
    if (data.status === 'active') { clearTimeout(state.currentCall.ringTimeout); updateCallStatus('Connected'); }
    if (['ended', 'rejected', 'missed'].includes(data.status)) {
      showToast('Call ended', data.status === 'rejected' ? 'The call was declined.' : 'The call has ended.');
      cleanupCall(true);
    }
  });
  const candidatesUnsub = onSnapshot(collection(callRef, 'calleeCandidates'), (snapshot) => {
    snapshot.docChanges().forEach((change) => { if (change.type === 'added' && state.currentCall) state.currentCall.pc.addIceCandidate(new RTCIceCandidate(change.doc.data())).catch(console.error); });
  });
  state.currentCall.callUnsub = callUnsub;
  state.currentCall.candidateUnsubs.push(candidatesUnsub);
}

function showIncomingCall(call) {
  const caller = getProfile(call.callerId) || { displayName: call.callerName || 'Akaora user', uid: call.callerId };
  showModal(`<div class="call-modal"><div class="call-rings">${avatar(caller, 'xl')}</div><h2 id="modalTitle">${escapeHtml(caller.displayName || 'Incoming call')}</h2><p>Incoming ${escapeHtml(call.type)} call</p><div class="incoming-call-actions"><button id="rejectCall" class="call-decline">${svg('phone')}Decline</button><button id="acceptCall" class="call-accept">${svg(call.type === 'video' ? 'video' : 'phone')}Accept</button></div></div>`, { locked: true });
  $('#rejectCall').onclick = async () => {
    await updateDoc(doc(db, 'calls', call.id), { status: 'rejected', endedAt: serverTimestamp() });
    closeModal(true);
  };
  $('#acceptCall').onclick = () => acceptIncomingCall(call, caller);
}

async function acceptIncomingCall(call, caller) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: call.type === 'video' ? { facingMode: 'user' } : false });
    const pc = createPeerConnection();
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    const callRef = doc(db, 'calls', call.id);
    state.currentCall = { id: call.id, callRef, pc, localStream: stream, remoteStream: new MediaStream(), type: call.type, role: 'callee', candidateUnsubs: [] };
    pc.ontrack = (event) => event.streams[0].getTracks().forEach((track) => state.currentCall.remoteStream.addTrack(track));
    pc.onicecandidate = (event) => { if (event.candidate) addDoc(collection(callRef, 'calleeCandidates'), event.candidate.toJSON()).catch(console.error); };
    await pc.setRemoteDescription(new RTCSessionDescription(call.offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await updateDoc(callRef, { answer: { type: answer.type, sdp: answer.sdp }, status: 'active', acceptedAt: serverTimestamp() });
    const callerCandidatesUnsub = onSnapshot(collection(callRef, 'callerCandidates'), (snapshot) => {
      snapshot.docChanges().forEach((change) => { if (change.type === 'added' && state.currentCall) state.currentCall.pc.addIceCandidate(new RTCIceCandidate(change.doc.data())).catch(console.error); });
    });
    const callUnsub = onSnapshot(callRef, (snapshot) => {
      if (snapshot.exists() && ['ended', 'rejected'].includes(snapshot.data().status)) cleanupCall(true);
    });
    state.currentCall.candidateUnsubs.push(callerCandidatesUnsub);
    state.currentCall.callUnsub = callUnsub;
    showActiveCallModal(caller, call.type, 'Connected');
  } catch (error) {
    await updateDoc(doc(db, 'calls', call.id), { status: 'rejected', endedAt: serverTimestamp() }).catch(() => {});
    cleanupCall(true);
    showToast('Call failed', error.message || authErrorMessage(error));
  }
}

function showActiveCallModal(profile, type, status) {
  showModal(`<div class="call-modal real-call-modal"><div class="call-video-stage"><video id="remoteVideo" autoplay playsinline></video><video id="localVideo" autoplay playsinline muted></video><div class="call-placeholder">${avatar(profile, 'xl')}</div></div><h2 id="modalTitle">${escapeHtml(profile?.displayName || 'Akaora user')}</h2><p id="callStatus">${escapeHtml(status)}</p><div class="call-timer" id="callTimer">00:00</div><span class="call-quality" id="callQuality"><i></i><span>Good network</span></span><div class="call-controls"><button id="toggleCallMic" class="active" title="Mute microphone">${svg('mic')}</button>${type === 'video' ? `<button id="toggleCallCamera" class="active" title="Toggle camera">${svg('video')}</button>` : ''}<button id="endCallButton" class="end" title="End call">${svg('phone')}</button></div><div class="call-extra-controls">${type === 'video' ? `<button id="switchCameraButton" type="button">↻ Camera</button><button id="shareScreenButton" type="button">▣ Share screen</button><button id="pipCallButton" type="button">◱ Picture-in-picture</button>` : ''}</div><div class="call-device-row"><select id="callMicSelect" aria-label="Microphone"></select><select id="callSpeakerSelect" aria-label="Speaker"></select>${type === 'video' ? `<select id="callCameraSelect" aria-label="Camera"></select>` : ''}</div></div>`, { locked: true });
  const localVideo = $('#localVideo');
  const remoteVideo = $('#remoteVideo');
  localVideo.srcObject = state.currentCall.localStream;
  remoteVideo.srcObject = state.currentCall.remoteStream;
  if (type !== 'video') $('.call-video-stage').classList.add('audio-only');
  const started = Date.now();
  state.currentCall.timer = setInterval(() => {
    const seconds = Math.floor((Date.now() - started) / 1000);
    $('#callTimer').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  }, 1000);
  populateCallDevices().catch(console.warn);
  $('#toggleCallMic').onclick = (event) => {
    const track = state.currentCall.localStream.getAudioTracks()[0]; if (!track) return;
    track.enabled = !track.enabled; event.currentTarget.classList.toggle('active', track.enabled);
  };
  $('#toggleCallCamera')?.addEventListener('click', (event) => {
    const track = state.currentCall.localStream.getVideoTracks()[0]; if (!track) return;
    track.enabled = !track.enabled; event.currentTarget.classList.toggle('active', track.enabled);
  });
  $('#switchCameraButton')?.addEventListener('click', async () => {
    const cameras = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    if (cameras.length < 2) return showToast('One camera found', 'No alternative camera is available.');
    const current = state.currentCall.localStream.getVideoTracks()[0]?.getSettings().deviceId;
    const next = cameras[(Math.max(0, cameras.findIndex((d) => d.deviceId === current)) + 1) % cameras.length];
    await switchInputDevice('video', next.deviceId);
  });
  $('#shareScreenButton')?.addEventListener('click', () => state.currentCall.screenTrack ? stopScreenShare() : startScreenShare());
  $('#pipCallButton')?.addEventListener('click', async () => {
    try { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else if (remoteVideo.requestPictureInPicture) await remoteVideo.requestPictureInPicture(); else showToast('Picture-in-picture unavailable', 'This browser does not support it.'); } catch (error) { showToast('Picture-in-picture failed', error.message); }
  });
  $('#callMicSelect')?.addEventListener('change', (e) => switchInputDevice('audio', e.target.value).catch((error) => showToast('Microphone change failed', error.message)));
  $('#callCameraSelect')?.addEventListener('change', (e) => switchInputDevice('video', e.target.value).catch((error) => showToast('Camera change failed', error.message)));
  $('#callSpeakerSelect')?.addEventListener('change', async (e) => {
    try { if (remoteVideo.setSinkId) await remoteVideo.setSinkId(e.target.value); else showToast('Speaker selection unavailable', 'Your browser does not support output-device selection.'); } catch (error) { showToast('Speaker change failed', error.message); }
  });
  $('#endCallButton').onclick = endCurrentCall;
}

function updateCallStatus(text) {
  if ($('#callStatus')) $('#callStatus').textContent = text;
}

async function endCurrentCall() {
  const call = state.currentCall;
  if (!call) return;
  await updateDoc(call.callRef, { status: 'ended', endedAt: serverTimestamp() }).catch(() => {});
  cleanupCall(true);
}

function cleanupCall(close = true) {
  const call = state.currentCall;
  if (call) {
    clearInterval(call.timer);
    clearTimeout(call.ringTimeout);
    clearTimeout(call.reconnectTimer);
    call.callUnsub?.();
    call.candidateUnsubs?.forEach((unsub) => unsub());
    call.screenTrack?.stop();
    call.localStream?.getTracks().forEach((track) => track.stop());
    call.remoteStream?.getTracks().forEach((track) => track.stop());
    call.pc?.close();
  }
  state.currentCall = null;
  if (close) closeModal(true);
}

function clearActiveAppState() {
  unsubscribeAll();
  state.user = null;
  state.profile = null;
  state.profiles.clear();
  state.chats = [];
  state.messages = [];
  state.calls = [];
  state.activeChatId = null;
  state.replying = null;
  state.editingId = null;
  closeActiveChat();
}

function upgradeGuestAccount() {
  persistGuestData();
  state.isGuest = false;
  state.guestData = null;
  clearActiveAppState();
  state.authMode = 'signup';
  switchAuthMethod('email');
  showAuth();
  updateAuthMode();
  $('#authName').focus();
  showToast('Create a connected account', 'Your local guest data remains saved in this browser.');
}

function confirmResetGuestData() {
  showModal(`<div class="modal-heading"><span class="section-hero-icon">${svg('trash')}</span><h2 id="modalTitle">Delete local guest data?</h2><p>This permanently removes the local profile, contacts, groups, chats and messages from this browser.</p></div><div class="guest-warning">This action cannot be undone.</div><button id="confirmGuestReset" class="primary-button full-width" type="button">Delete local data</button>`);
  $('#confirmGuestReset').onclick = () => {
    localStorage.removeItem(GUEST_DATA_KEY);
    state.isGuest = false;
    state.guestData = null;
    clearActiveAppState();
    closeModal(true);
    showAuth();
    showToast('Local data deleted', 'The guest profile was removed from this browser.');
  };
}

async function logout() {
  try {
    await updatePresence(false);
    if (state.isGuest) {
      persistGuestData();
      state.isGuest = false;
      state.guestData = null;
      clearActiveAppState();
      showAuth();
      return;
    }
    unsubscribeAll();
    await signOut(auth);
  } catch (error) { showToast('Sign out failed', authErrorMessage(error)); }
}

function openPrimaryAction() {
  if (state.section === 'groups') openCreateGroupModal();
  else openNewChatModal();
}

function bindEvents() {
  hydrateIcons();
  $('#authForm').addEventListener('submit', handleEmailAuth);
  $('#phoneAuthForm').addEventListener('submit', handlePhoneAuth);
  $('#googleButton').addEventListener('click', handleGoogleAuth);
  $('#guestButton').addEventListener('click', showGuestSetupModal);
  $('#forgotPasswordButton').addEventListener('click', handleForgotPassword);
  $('#authModeToggle').addEventListener('click', () => { state.authMode = state.authMode === 'signin' ? 'signup' : 'signin'; updateAuthMode(); });
  $('#emailAuthTab').addEventListener('click', () => switchAuthMethod('email'));
  $('#phoneAuthTab').addEventListener('click', () => switchAuthMethod('phone'));
  $('#changePhoneButton').addEventListener('click', resetPhoneAuth);
  $('#passwordToggle').addEventListener('click', () => {
    const password = $('#authPassword');
    password.type = password.type === 'password' ? 'text' : 'password';
    $('#passwordToggle').textContent = password.type === 'password' ? 'Show' : 'Hide';
  });

  $('#chatSearch').addEventListener('input', renderChatList);
  $('#filterTabs').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    state.filter = button.dataset.filter;
    syncFilterTabs();
    renderChatList();
  });
  $$('.rail-button[data-section], .mobile-bottom-nav button').forEach((button) => button.addEventListener('click', () => setSection(button.dataset.section)));
  $('#primaryActionButton').addEventListener('click', openPrimaryAction);
  $('#emptyNewChatButton').addEventListener('click', openNewChatModal);
  $('#profileButton').onclick = () => { void openProfileModal(); };
  $('#mobileBackButton').addEventListener('click', () => {
    if ($('#appView').classList.contains('details-open')) $('#appView').classList.remove('details-open');
    else $('#workspace').classList.remove('mobile-open');
  });
  $('#detailsButton').addEventListener('click', toggleDetails);
  $('#closeDetailsButton').addEventListener('click', () => $('#appView').classList.remove('details-open'));
  $('#detailsScrim').addEventListener('click', () => $('#appView').classList.remove('details-open'));
  $('#searchMessagesButton').addEventListener('click', () => toggleMessageSearch());
  $('#closeMessageSearch').addEventListener('click', () => toggleMessageSearch(false));
  $('#messageSearch').addEventListener('input', (event) => renderMessages(event.target.value));
  $('#voiceCallButton').addEventListener('click', () => startCall('voice'));
  $('#videoCallButton').addEventListener('click', () => startCall('video'));
  $('#chatMenuButton').addEventListener('click', openChatMenu);

  $('#messageInput').addEventListener('input', handleTypingActivity);
  $('#messageInput').addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendCurrentMessage(); } });
  $('#sendButton').addEventListener('click', sendCurrentMessage);
  $('#cancelReply').addEventListener('click', () => { state.replying = null; $('#replyBar').classList.add('hidden'); });
  $('#cancelEdit').addEventListener('click', () => { state.editingId = null; $('#editBar').classList.add('hidden'); $('#messageInput').value = ''; resizeComposer(); });

  const emojis = ['😀','😂','😍','🥳','😎','🤔','👏','👍','🔥','💜','🚀','✅','🎉','🙏','💡','📌','💻','🎨','✨','❤️','🙂','🙌','💬','📎'];
  $('#emojiPanel').innerHTML = emojis.map((emoji) => `<button>${emoji}</button>`).join('');
  $$('#emojiPanel button').forEach((button) => button.addEventListener('click', () => {
    $('#messageInput').value += button.textContent;
    resizeComposer();
    $('#messageInput').focus();
  }));
  $('#emojiButton').addEventListener('click', (event) => { event.stopPropagation(); $('#emojiPanel').classList.toggle('hidden'); $('#attachmentMenu').classList.add('hidden'); });
  $('#attachmentButton').addEventListener('click', (event) => { event.stopPropagation(); $('#attachmentMenu').classList.toggle('hidden'); $('#emojiPanel').classList.add('hidden'); });
  $$('[data-attachment]').forEach((button) => button.addEventListener('click', () => handleAttachment(button.dataset.attachment)));
  $('#imagePicker').addEventListener('change', (event) => { uploadAttachment(event.target.files?.[0], 'image').finally(() => { event.target.value = ''; }); });
  $('#filePicker').addEventListener('change', (event) => { uploadAttachment(event.target.files?.[0], 'file').finally(() => { event.target.value = ''; }); });
  $('#voiceRecordButton').addEventListener('click', toggleVoiceRecording);

  $('#scrollBottomButton').addEventListener('click', () => $('#messageStage').scrollTo({ top: $('#messageStage').scrollHeight, behavior: 'smooth' }));
  $('#messageStage').addEventListener('scroll', () => {
    const stage = $('#messageStage');
    $('#scrollBottomButton').classList.toggle('hidden', stage.scrollHeight - stage.scrollTop - stage.clientHeight < 160);
  });
  $('#modalClose').addEventListener('click', () => closeModal());
  $('#modalBackdrop').addEventListener('click', (event) => { if (event.target.id === 'modalBackdrop' && !state.currentCall) closeModal(); });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('#contextMenu')) $('#contextMenu').classList.add('hidden');
    if (!event.target.closest('#emojiPanel') && !event.target.closest('#emojiButton')) $('#emojiPanel').classList.add('hidden');
    if (!event.target.closest('#attachmentMenu') && !event.target.closest('#attachmentButton')) $('#attachmentMenu').classList.add('hidden');
  });
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setSection('chats'); $('#chatSearch').focus(); }
    if (event.key === 'Escape' && !state.currentCall) {
      closeModal();
      $('#appView').classList.remove('details-open');
      toggleMessageSearch(false);
      $('#workspace').classList.remove('mobile-open');
    }
  });

  let resizeFrame;
  const onResponsiveChange = () => { cancelAnimationFrame(resizeFrame); resizeFrame = requestAnimationFrame(syncResponsiveLayout); };
  addEventListener('resize', onResponsiveChange, { passive: true });
  addEventListener('orientationchange', onResponsiveChange, { passive: true });
  window.visualViewport?.addEventListener('resize', onResponsiveChange, { passive: true });
  document.addEventListener('visibilitychange', () => {
    updatePresence(!document.hidden);
    if (document.hidden) stopPresenceHeartbeat();
    else startPresenceHeartbeat();
  });
  addEventListener('beforeunload', () => { stopPresenceHeartbeat(); updatePresence(false); });
}

async function boot() {
  syncResponsiveLayout();
  bindEvents();
  applySettings();
  showAuth();

  onAuthStateChanged(auth, async (user) => {
    if (state.isGuest) return;
    unsubscribeAll();
    state.user = user;
    state.profile = null;
    state.profiles.clear();
    state.chats = [];
    state.messages = [];
    state.activeChatId = null;
    if (!user) {
      showAuth();
      return;
    }
    try {
      const provisioningDeadline = Date.now() + 6000;
      while (state.authProvisioning && Date.now() < provisioningDeadline) await new Promise((resolve) => setTimeout(resolve, 100));
      const ready = await ensureUserProfile(user);
      if (!ready) return;
      await enterAuthenticatedApp();
    } catch (error) {
      showAuth();
      $('#authError').textContent = authErrorMessage(error);
    }
  });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').then((registration) => { serviceWorkerRegistration = registration; }).catch(console.warn);
  }
}

boot();
