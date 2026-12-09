export const sessionChangeKey = "orumai-browser-session";

export const readSessionChange = () => {
  try {
    return localStorage.getItem(sessionChangeKey) ?? "0";
  } catch {
    return null;
  }
};

export const markBrowserSessionChanged = () => {
  try {
    const epoch = crypto.randomUUID();
    localStorage.setItem(sessionChangeKey, epoch);
    return epoch;
  } catch {
    return null;
  }
};
