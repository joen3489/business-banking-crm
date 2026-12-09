/* global document, fetch, history, location, URLSearchParams, window */
const mount = document.getElementById('sign-in');
const errorBox = document.getElementById('sign-in-error');
const frontend = mount.dataset.frontend;
const key = mount.dataset.key;
let exchanging = false;

/** Shows a message, turning an https link in it into a real anchor. */
function showError(message) {
  const found = /https:\/\/[^\s,]+/.exec(message);
  errorBox.replaceChildren();
  if (!found) {
    errorBox.append(message);
    return;
  }
  const link = document.createElement('a');
  link.href = found[0];
  link.textContent = found[0];
  errorBox.append(
    message.slice(0, found.index),
    link,
    message.slice(found.index + found[0].length),
  );
}

// Pinned together: clerk-js 6.41 no longer bundles its UI, which ships separately as @clerk/ui.
const CLERK_JS = '@clerk/clerk-js@6.41.0/dist/clerk.browser.js';
const CLERK_UI = '@clerk/ui@1.42.0/dist/ui.browser.js';

function loadScript(path, attributes) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.async = true;
    script.crossOrigin = 'anonymous';
    for (const [name, value] of Object.entries(attributes)) {
      script.setAttribute(name, value);
    }
    script.src = `${frontend}/npm/${path}`;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Clerk could not load. Please try again.'));
    document.head.append(script);
  });
}

function loadClerk() {
  return Promise.all([
    loadScript(CLERK_JS, { 'data-clerk-publishable-key': key }),
    loadScript(CLERK_UI, {}),
  ]);
}

async function exchange(clerk) {
  if (exchanging) {
    return;
  }
  exchanging = true;
  const token = await clerk.session.getToken();
  const response = await fetch('/auth/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (response.ok) {
    const done = await response.json().catch(() => ({}));
    location.assign(done.redirect || '/');
    return;
  }
  const body = await response.json().catch(() => ({}));
  showError(body.error || 'Sign-in was refused.');
  exchanging = false;
  await clerk.signOut();
  clerk.mountSignIn(mount);
}

async function start() {
  await loadClerk();
  const clerk = window.Clerk;
  await clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
  // Arriving from Sign out: end the Clerk session as well, or the page would sign straight back in.
  if (new URLSearchParams(location.search).has('signed-out')) {
    if (clerk.session) {
      await clerk.signOut();
    }
    history.replaceState(null, '', location.pathname);
  }
  // Arriving from an invitation: a session already open in this browser belongs to someone else,
  // so end it before the invitation is accepted.
  if (new URLSearchParams(location.search).has('__clerk_ticket') && clerk.session) {
    await clerk.signOut();
  }
  clerk.addListener(({ session }) => {
    if (session) {
      exchange(clerk).catch((error) => {
        showError(error.message);
      });
    }
  });
  if (clerk.session) {
    await exchange(clerk);
  } else {
    clerk.mountSignIn(mount);
  }
}

start().catch((error) => {
  showError(error.message);
});
