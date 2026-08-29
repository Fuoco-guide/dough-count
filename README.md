# Dough Count

A shared pizza dough counter for the kitchen. Tap a circle each time one goes
out and the number drops on every phone at once.

Live: https://fuoco-guide.github.io/dough-count/

## How it works

- One circle per dough. Tap the card to remove one, `+1` to put one back.
- **Undo** reverses the last tap.
- **Setup** renames the doughs, sets how many were made, sets the warning
  number, and adds or removes doughs.
- **Start new service** resets every count to the morning number.
- Ring turns amber at the warning number and red at zero.

## Sync

Counts live in one Firestore document, `dough/state`. Taps are written as
atomic `increment()` operations, so two phones tapping the same second both
land. Firestore's offline queue holds taps made with no signal and sends them
when the connection returns.

Without a Firebase config in `app.js` the app still runs, but each phone keeps
its own count in `localStorage`.

## Setup

Paste the Firebase web config into `FIREBASE_CONFIG` at the top of `app.js`.

Firestore rules:

    rules_version = '2';
    service cloud.firestore {
      match /databases/{database}/documents {
        match /dough/{document=**} {
          allow read, write: if request.auth != null;
        }
      }
    }

Anonymous sign-in must be enabled in Authentication → Sign-in method.

## Files

| File | What it is |
|---|---|
| `index.html` | Markup and all styles |
| `app.js` | Counter logic, Firestore sync, setup sheet |
| `sw.js` | Service worker, network first for the app, cache first for icons |
| `manifest.json` | Home screen install |
