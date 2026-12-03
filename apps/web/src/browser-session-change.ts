export const sessionChangeKey = "orumai-browser-session";

export const readSessionChange = () => {
  try {
    return localStorage.getItem(sessionChangeKey);
  } catch {
    return null;
  }
};

export const markBrowserSessionChanged = () => {
  try {
    localStorage.setItem(sessionChangeKey, crypto.randomUUID());
  } catch {
    // Storage can be unavailable in this browser.
  }
};
