# Akaora Messenger — Connected Accounts + Notifications Build

This build extends the secure Firebase messenger with username-first accounts, persistent sessions, exact identity search, optional account linking and Firebase Cloud Messaging.

## Included

### Username account system

- Create an account with only `@username`, password and password confirmation.
- Sign in later with the same username and password.
- Firebase `browserLocalPersistence` keeps the account signed in after refresh, browser restart and PWA reopening.
- Username password hashes are stored only in the server-only `authCredentials` collection and are checked by Cloud Functions using bcrypt.
- Firebase custom tokens open the same Firebase UID, Firestore chats and Storage files.

### Connected identities

Open **Settings → Account & Security** to:

- Connect and verify an email address.
- Connect a phone number through SMS OTP.
- Connect a Google account.
- Change the username password.
- Enable or disable discovery by verified email and connected phone.

Email addresses and phone numbers are kept in `privateUsers`. Search results return only the public profile.

### Find people

The New Chat dialog accepts an exact:

- `@username`
- verified email address
- connected phone number in international format, such as `+919876543210`

Email and phone discovery can be disabled by the profile owner.

### Notifications

- In-app notification permission card after connected login.
- FCM token registration per browser/device.
- Foreground Firebase messages.
- Background service-worker notifications.
- Notification click opens the relevant conversation.
- Cloud Functions send notifications for new messages, calls and reactions.
- Group creation/activity is delivered through its Firestore message notification.

## Required Firebase setup

Use project `akaora-connect`.

### 1. Enable Authentication providers

Firebase Console → Authentication → Sign-in method:

- Email/Password — required when a user connects an email.
- Google — required for connected Google accounts.
- Phone — required for connected phone numbers and phone login.

Add localhost and every deployed domain under Authorized domains.

### 2. Create Firestore and Storage

Create the default Firestore database and initialize Firebase Storage.

### 3. Add the public Web Push VAPID key

Firebase Console → Project settings → Cloud Messaging → Web configuration → Web Push certificates.

Generate a key pair and paste only the public key into:

```js
// firebase-config.js
export const webPushVapidKey = "PASTE_PUBLIC_VAPID_KEY_HERE";
```

Never add a service-account JSON, private key or server credential to frontend files.

### 4. Install dependencies

```bash
npm install
cd functions
npm install
cd ..
```

### 5. Deploy backend, rules, indexes and web app

Cloud Functions are required for username registration/login, email/phone discovery and push delivery.

```bash
npx firebase login
npx firebase use akaora-connect
npx firebase deploy --only functions,firestore:rules,firestore:indexes,storage,hosting
```

### 6. Run locally

```bash
npm run dev
```

Open the localhost URL printed by Vite. Do not use a `file://` URL.

## Data layout

```text
users/{uid}                         public profile
users/{uid}/devices/{deviceId}      browser FCM tokens
privateUsers/{uid}                  private email/phone/provider data
usernames/{username}                unique username reservation
authCredentials/{uid}               server-only bcrypt password hash
conversations/{conversationId}      chats
authCredentials                     no client reads or writes
```

## Important production notes

- Deploy Cloud Functions before testing username signup or username login.
- Email discovery activates only after Firebase reports the linked email as verified and the app syncs the identity.
- Use Firebase test phone numbers while developing phone flows.
- Enable Firebase App Check after validating legitimate traffic.
- Add rate limiting/abuse monitoring before a public launch.
- Add a TURN server for reliable WebRTC calls on restrictive networks.
- This build does not implement end-to-end message encryption.

## Responsive authentication scrolling

The authentication panel now has a dedicated, visible, theme-aware vertical scrollbar on desktop and short-height windows. The form remains vertically centered when it fits, shifts safely to the top when it is taller than the viewport, and uses the page scroll on tablets and phones so every login, signup, guest, Google, phone and notification-related option remains accessible.

## Enhanced WebRTC calling update

This build adds the uploaded Akaora Messenger logo throughout the authentication screen, navigation rail, favicon, PWA manifest, and notification fallback icon.

Enhanced one-to-one calls now include voice/video calling, incoming and missed-call handling, call history, microphone/camera controls, camera switching, microphone/speaker/camera selection where supported, browser echo cancellation/noise suppression, connection-quality status, ICE restart after temporary failure, picture-in-picture, screen sharing, privacy/block checks based on profile fields, and optional TURN configuration.

For reliable production calls, define TURN credentials before `app.js` loads:

```html
<script>
window.AKAORA_TURN_CONFIG = {
  urls: ["turn:turn.example.com:3478", "turns:turn.example.com:5349"],
  username: "short-lived-username",
  credential: "short-lived-credential"
};
</script>
```

Do not commit permanent TURN credentials to the client. Generate short-lived credentials from a trusted backend.

Group calling still requires an SFU/media-server architecture (for example LiveKit, mediasoup, Janus, or an equivalent managed service). It is not represented as completed by this build.
