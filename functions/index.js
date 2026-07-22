const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
const bcrypt = require('bcryptjs');

initializeApp();
const db = getFirestore();
const auth = getAuth();
const messaging = getMessaging();

const REGION = 'asia-south1';
const USERNAME_RE = /^[a-z0-9_]{3,24}$/;
const PASSWORD_RE = /^(?=.*[A-Za-z])(?=.*\d).{8,128}$/;

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase().replace(/^@/, '');
}

function normalizePhone(value) {
  const phone = String(value || '').trim().replace(/[\s()-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : '';
}

function requireAuth(request) {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in is required.');
  return request.auth.uid;
}

function publicProfile(data, uid) {
  return {
    uid,
    displayName: data.displayName || data.username || 'Akaora user',
    username: data.username || data.usernameLower || '',
    usernameLower: data.usernameLower || data.username || '',
    photoURL: data.photoURL || '',
    about: data.about || 'Available on Akaora Messenger',
    online: Boolean(data.online),
    lastSeen: data.lastSeen || null
  };
}

exports.registerUsernameAccount = onCall({ region: REGION, enforceAppCheck: false }, async (request) => {
  const username = normalizeUsername(request.data?.username);
  const password = String(request.data?.password || '');
  if (!USERNAME_RE.test(username)) throw new HttpsError('invalid-argument', 'Use 3–24 letters, numbers or underscores.');
  if (!PASSWORD_RE.test(password)) throw new HttpsError('invalid-argument', 'Use at least 8 characters with a letter and a number.');

  const usernameRef = db.collection('usernames').doc(username);
  if ((await usernameRef.get()).exists) throw new HttpsError('already-exists', 'This username is already taken.');

  const uid = db.collection('_ids').doc().id;
  let createdAuthUser = false;
  try {
    await auth.createUser({ uid, displayName: username, disabled: false });
    createdAuthUser = true;
    const passwordHash = await bcrypt.hash(password, 12);
    await db.runTransaction(async (tx) => {
      const usernameSnap = await tx.get(usernameRef);
      if (usernameSnap.exists) throw new HttpsError('already-exists', 'This username is already taken.');
      const now = Timestamp.now();
      tx.create(usernameRef, { uid, username, createdAt: now, updatedAt: now });
      tx.create(db.collection('users').doc(uid), {
        uid,
        displayName: username,
        username,
        usernameLower: username,
        photoURL: '',
        about: 'Available on Akaora Messenger',
        online: true,
        lastSeen: now,
        createdAt: now,
        updatedAt: now
      });
      tx.create(db.collection('privateUsers').doc(uid), {
        uid,
        email: '',
        emailLower: '',
        emailVerified: false,
        phoneNumber: '',
        providers: ['custom'],
        searchableByEmail: true,
        searchableByPhone: true,
        createdAt: now,
        updatedAt: now
      });
      tx.create(db.collection('authCredentials').doc(uid), {
        uid,
        username,
        passwordHash,
        failedAttempts: 0,
        createdAt: now,
        updatedAt: now
      });
    });
    return { token: await auth.createCustomToken(uid), username };
  } catch (error) {
    if (createdAuthUser) await auth.deleteUser(uid).catch(() => {});
    if (error instanceof HttpsError) throw error;
    console.error('registerUsernameAccount failed', error);
    throw new HttpsError('internal', 'The account could not be created.');
  }
});

exports.loginWithUsername = onCall({ region: REGION, enforceAppCheck: false }, async (request) => {
  const username = normalizeUsername(request.data?.username);
  const password = String(request.data?.password || '');
  if (!USERNAME_RE.test(username) || !password) throw new HttpsError('invalid-argument', 'Enter a valid username and password.');

  const usernameSnap = await db.collection('usernames').doc(username).get();
  if (!usernameSnap.exists) throw new HttpsError('invalid-argument', 'Incorrect username or password.');
  const uid = usernameSnap.data().uid;
  const credentialRef = db.collection('authCredentials').doc(uid);
  const credentialSnap = await credentialRef.get();
  const credentialData = credentialSnap.data() || {};
  const lastFailedMs = credentialData.lastFailedAt?.toMillis?.() || 0;
  if ((credentialData.failedAttempts || 0) >= 5 && Date.now() - lastFailedMs < 15 * 60 * 1000) {
    throw new HttpsError('resource-exhausted', 'Too many attempts. Try again after 15 minutes.');
  }
  if (!credentialSnap.exists || !(await bcrypt.compare(password, credentialData.passwordHash || ''))) {
    await credentialRef.set({ failedAttempts: FieldValue.increment(1), lastFailedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
    throw new HttpsError('invalid-argument', 'Incorrect username or password.');
  }
  await credentialRef.set({ failedAttempts: 0, lastLoginAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { token: await auth.createCustomToken(uid), username };
});

exports.changeUsernamePassword = onCall({ region: REGION, enforceAppCheck: false }, async (request) => {
  const uid = requireAuth(request);
  const currentPassword = String(request.data?.currentPassword || '');
  const newPassword = String(request.data?.newPassword || '');
  if (!PASSWORD_RE.test(newPassword)) throw new HttpsError('invalid-argument', 'Use at least 8 characters with a letter and a number.');
  const ref = db.collection('authCredentials').doc(uid);
  const snap = await ref.get();
  if (!snap.exists || !(await bcrypt.compare(currentPassword, snap.data().passwordHash || ''))) {
    throw new HttpsError('permission-denied', 'The current password is incorrect.');
  }
  await ref.update({ passwordHash: await bcrypt.hash(newPassword, 12), updatedAt: FieldValue.serverTimestamp() });
  return { ok: true };
});

exports.syncPrivateIdentity = onCall({ region: REGION, enforceAppCheck: false }, async (request) => {
  const uid = requireAuth(request);
  const user = await auth.getUser(uid);
  const ref = db.collection('privateUsers').doc(uid);
  const existing = (await ref.get()).data() || {};
  const searchableByEmail = typeof request.data?.searchableByEmail === 'boolean' ? request.data.searchableByEmail : existing.searchableByEmail !== false;
  const searchableByPhone = typeof request.data?.searchableByPhone === 'boolean' ? request.data.searchableByPhone : existing.searchableByPhone !== false;
  const email = String(user.email || '');
  const phoneNumber = String(user.phoneNumber || '');
  await ref.set({
    uid,
    email,
    emailLower: email.toLowerCase(),
    emailVerified: Boolean(user.emailVerified),
    phoneNumber,
    providers: [...new Set(['custom', ...user.providerData.map((provider) => provider.providerId)])],
    searchableByEmail,
    searchableByPhone,
    createdAt: existing.createdAt || FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  return { email, emailVerified: Boolean(user.emailVerified), phoneNumber, searchableByEmail, searchableByPhone };
});

exports.findUserIdentity = onCall({ region: REGION, enforceAppCheck: false }, async (request) => {
  const requesterUid = requireAuth(request);
  const raw = String(request.data?.query || '').trim();
  if (!raw || raw.length > 320) throw new HttpsError('invalid-argument', 'Enter a username, email address or phone number.');
  let uid = '';

  if (raw.includes('@') && !raw.startsWith('@')) {
    const email = raw.toLowerCase();
    const result = await db.collection('privateUsers')
      .where('emailLower', '==', email)
      .where('emailVerified', '==', true)
      .where('searchableByEmail', '==', true)
      .limit(1).get();
    uid = result.empty ? '' : result.docs[0].id;
  } else if (normalizePhone(raw)) {
    const phone = normalizePhone(raw);
    const result = await db.collection('privateUsers')
      .where('phoneNumber', '==', phone)
      .where('searchableByPhone', '==', true)
      .limit(1).get();
    uid = result.empty ? '' : result.docs[0].id;
  } else {
    const username = normalizeUsername(raw);
    if (!USERNAME_RE.test(username)) throw new HttpsError('invalid-argument', 'Enter a valid username, email or phone number.');
    const snap = await db.collection('usernames').doc(username).get();
    uid = snap.exists ? snap.data().uid : '';
  }

  if (!uid || uid === requesterUid) throw new HttpsError('not-found', 'No matching user was found.');
  const profileSnap = await db.collection('users').doc(uid).get();
  if (!profileSnap.exists) throw new HttpsError('not-found', 'No matching user was found.');
  return { profile: publicProfile(profileSnap.data(), uid) };
});

async function sendToUser(uid, payload) {
  const devices = await db.collection('users').doc(uid).collection('devices').where('enabled', '==', true).get();
  const tokens = devices.docs.map((doc) => doc.data().token).filter(Boolean).slice(0, 500);
  if (!tokens.length) return;
  const response = await messaging.sendEachForMulticast({
    tokens,
    notification: payload.notification,
    data: Object.fromEntries(Object.entries(payload.data || {}).map(([key, value]) => [key, String(value)])),
    webpush: { fcmOptions: { link: payload.link || '/' } }
  });
  const invalid = [];
  response.responses.forEach((result, index) => {
    const code = result.error?.code || '';
    if (!result.success && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(code)) invalid.push(tokens[index]);
  });
  if (invalid.length) {
    const batch = db.batch();
    devices.docs.filter((doc) => invalid.includes(doc.data().token)).forEach((doc) => batch.delete(doc.ref));
    await batch.commit().catch(() => {});
  }
}

exports.notifyNewMessage = onDocumentCreated({ region: REGION, document: 'conversations/{conversationId}/messages/{messageId}' }, async (event) => {
  const message = event.data?.data();
  if (!message || message.deleted) return;
  const conversationId = event.params.conversationId;
  const conversationSnap = await db.collection('conversations').doc(conversationId).get();
  if (!conversationSnap.exists) return;
  const conversation = conversationSnap.data();
  const senderSnap = await db.collection('users').doc(message.senderId).get();
  const senderName = senderSnap.data()?.displayName || 'Akaora user';
  const bodyByType = { image: 'Sent a photo', file: 'Sent a document', voice: 'Sent a voice note', contact: 'Shared a contact', meet: 'Shared an Akaora Meet invitation', call: 'Call update' };
  const body = bodyByType[message.type] || String(message.text || 'New message').slice(0, 160);
  const recipients = (conversation.memberIds || []).filter((uid) => uid !== message.senderId);
  await Promise.all(recipients.map((uid) => sendToUser(uid, {
    notification: { title: conversation.type === 'group' ? `${senderName} · ${conversation.title || 'Group'}` : senderName, body },
    data: { type: 'message', conversationId, messageId: event.params.messageId, senderId: message.senderId },
    link: `/?chat=${encodeURIComponent(conversationId)}`
  })));
});

exports.notifyIncomingCall = onDocumentCreated({ region: REGION, document: 'calls/{callId}' }, async (event) => {
  const call = event.data?.data();
  if (!call?.recipientId || !call?.callerId) return;
  await sendToUser(call.recipientId, {
    notification: { title: call.callerName || 'Akaora user', body: `Incoming ${call.type === 'video' ? 'video' : 'voice'} call` },
    data: { type: 'call', callId: event.params.callId, conversationId: call.conversationId || '' },
    link: `/?call=${encodeURIComponent(event.params.callId)}`
  });
});

exports.notifyReaction = onDocumentUpdated({ region: REGION, document: 'conversations/{conversationId}/messages/{messageId}' }, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after || after.deleted || !after.senderId) return;
  const oldReactions = before.reactions || {};
  const newReactions = after.reactions || {};
  const changedUid = Object.keys(newReactions).find((uid) => newReactions[uid] && newReactions[uid] !== oldReactions[uid]);
  if (!changedUid || changedUid === after.senderId) return;
  const reactor = await db.collection('users').doc(changedUid).get();
  const reactorName = reactor.data()?.displayName || 'Someone';
  await sendToUser(after.senderId, {
    notification: { title: 'New reaction', body: `${reactorName} reacted ${newReactions[changedUid]} to your message` },
    data: { type: 'reaction', conversationId: event.params.conversationId, messageId: event.params.messageId },
    link: `/?chat=${encodeURIComponent(event.params.conversationId)}`
  });
});
