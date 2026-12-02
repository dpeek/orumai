export const sessionChangeKey = "orumai-browser-session";

export const readSessionChange = () => {
  try {
    return localStorage.getItem(sessionChangeKey);
  } catch {
    return null;
  }
};
