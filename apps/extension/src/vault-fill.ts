type Kind = "login" | "password" | "username" | "code";
type Field = Exclude<Kind, "login">;
type Values = Partial<Record<Field, string>>;
export type Page = { id: number; url: URL };
export type FillTarget = { id: string; documentId: string; kind: Kind };

// Chrome serializes this function. Keep it self-contained. The first call
// identifies the fields without receiving secrets or returning page content.
// A second call must find those same inputs in the same document and form.
function onPage(href: string, id: string, values: Values | null): Kind | null {
  const onSite = () =>
    window === window.top &&
    window.isSecureContext &&
    document.visibilityState === "visible" &&
    location.protocol === "https:" &&
    location.href === href;
  if (!onSite()) return null;

  const rendered = (input: HTMLInputElement) =>
    !input.closest('[hidden], [inert], [aria-hidden="true"]') &&
    input.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const editable = (input: HTMLInputElement) => {
    if (input.matches(":disabled, [readonly]")) return false;
    const { x, y, height, width } = input.getBoundingClientRect();
    return (
      width >= 8 &&
      height >= 8 &&
      document.elementFromPoint(x + width / 2, y + height / 2) === input
    );
  };
  const allows = (element: Element, attribute: string) => {
    const url = element.getAttribute(attribute);
    if (!url) return true;
    const target = URL.parse(url, document.baseURI);
    return (
      target?.protocol === "https:" &&
      target.origin === location.origin &&
      !target.username &&
      !target.password
    );
  };
  const safe = (form: HTMLFormElement | null) =>
    !form ||
    (allows(form, "action") &&
      [
        ...document.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
          "button[formaction], input[formaction]",
        ),
      ].every(
        (submit) => submit.form !== form || allows(submit, "formaction"),
      ));

  const hint = (input: HTMLInputElement, token: string) =>
    input.autocomplete.toLowerCase().split(/\s+/u).includes(token);
  const isCode = (input: HTMLInputElement) =>
    hint(input, "one-time-code") ||
    /^(?:(otp|totp|mfa|2fa)(?:[_-]?(?:code|token))?|(?:verification|authenticator)[_-]?code)$/iu.test(
      input.name || input.id,
    );
  const identify = () => {
    // Count rendered fields below the fold too (e.g. password confirmation).
    // Only the actual fill targets must be in view and unobstructed.
    const inputs = [...document.querySelectorAll("input")].filter(
      (input) =>
        /^(text|email|tel|number|password)$/u.test(input.type) &&
        rendered(input),
    );
    const codes = inputs.filter(isCode);
    const passwords = inputs.filter(
      (input) => input.type === "password" && !isCode(input),
    );
    if (
      codes.length + passwords.length > 1 ||
      inputs.some((input) => hint(input, "new-password"))
    )
      return null;

    const fields: Partial<Record<Field, HTMLInputElement>> = {};
    const password = passwords[0];
    const code = codes[0];
    if (code) {
      fields.code = code;
    } else {
      if (
        /sign[-_]?up|register|reset|create[-_]?account|change[-_]?password/iu.test(
          location.pathname,
        )
      )
        return null;
      if (password) {
        if (
          password.autocomplete &&
          !/^(off|on)$/iu.test(password.autocomplete) &&
          !hint(password, "current-password")
        )
          return null;
        if (
          /new|confirm|repeat|sign[-_]?up|register|reset|\b(pin|cvv|cvc)\b/iu.test(
            [
              password.name,
              password.id,
              password.form?.id,
              password.form?.getAttribute("action"),
            ].join(" "),
          )
        )
          return null;
        fields.password = password;
      }
      const candidates = inputs.filter((input) => {
        if (input === password || !/^(text|email|tel)$/u.test(input.type))
          return false;
        if (hint(input, "username")) return true;
        if (!password || input.form !== password.form) return false;
        return (
          input.type === "email" ||
          hint(input, "email") ||
          /^(login|identifier|email(address)?|user([_-]?(name|id|email))?)$/iu.test(
            input.name || input.id,
          ) ||
          (!input.name &&
            !input.id &&
            !input.autocomplete &&
            input.type === "text" &&
            inputs.indexOf(input) < inputs.indexOf(password))
        );
      });
      if (candidates.length > 1) return null;
      const user = candidates[0];
      if (user) fields.username = user;
      if (!user && !password) return null;
    }

    const kind: Kind = code
      ? "code"
      : !password
        ? "username"
        : fields.username
          ? "login"
          : "password";
    const form = (code ?? password ?? fields.username!).form;
    const controls = Object.entries(fields) as [Field, HTMLInputElement][];
    if (
      !onSite() ||
      !safe(form) ||
      !controls.every(([, input]) => input.form === form && editable(input))
    )
      return null;
    return { kind, form, fields, controls };
  };
  const plan = identify();
  if (!plan) return null;
  const { kind, form, fields, controls } = plan;

  // An isolated-world property is invisible to page JS. Weak references
  // allow replaced controls to disappear even when the popup is dismissed.
  const isolated = document as Document & {
    orumaiFill?: WeakMap<Element, string>;
  };
  if (!values) {
    const marks = new WeakMap<Element, string>();
    marks.set(form ?? document.documentElement, id + kind);
    for (const [field, input] of controls) marks.set(input, id + field);
    isolated.orumaiFill = marks;
    return kind;
  }
  const marks = isolated.orumaiFill;
  delete isolated.orumaiFill;
  const set = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  if (
    !marks ||
    !set ||
    marks.get(form ?? document.documentElement) !== id + kind ||
    controls.some(([field, input]) => marks.get(input) !== id + field) ||
    !Object.keys(values).length ||
    Object.entries(values).some(([key, value]) => {
      const input = fields[key as Field];
      return (
        !input ||
        !value ||
        (input.maxLength >= 0 && value.length > input.maxLength)
      );
    })
  )
    return null;

  for (const field of ["username", "password", "code"] as const) {
    const value = values[field];
    const input = fields[field];
    if (!value || !input) continue;
    // A controlled input's event handler can replace the next field, navigate
    // or reveal a password. Never write that next value to a changed target.
    if (field === "password" && values.username) {
      const current = identify();
      if (
        current?.kind !== kind ||
        current.form !== form ||
        current.fields.password !== input ||
        current.fields.username !== fields.username ||
        fields.username?.value !== values.username
      )
        return null;
    }
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    if (input.value !== value) return null;
  }
  return kind;
}

export const inspectForm = async (page: Page): Promise<FillTarget | null> => {
  const id = crypto.randomUUID();
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: page.id },
    world: "ISOLATED",
    func: onPage,
    args: [page.url.href, id, null],
  });
  if (!result?.result || result.frameId !== 0 || !result.documentId)
    return null;
  return { id, documentId: result.documentId, kind: result.result };
};

export const fillForm = async (
  page: Page,
  target: FillTarget,
  values: Values,
) => {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: page.id, documentIds: [target.documentId] },
    world: "ISOLATED",
    func: onPage,
    args: [page.url.href, target.id, values],
  });
  return (
    result?.frameId === 0 &&
    result.documentId === target.documentId &&
    result.result === target.kind
  );
};
