export const sandboxProfile = "orumai-runner";
export const sandboxArgsFor = (
  writable: string[],
  readOnly: string[],
  denied: string[],
) =>
  [
    `default_permissions="${sandboxProfile}"`,
    `permissions.${sandboxProfile}.extends=":workspace"`,
    `permissions.${sandboxProfile}.filesystem={${[
      ...writable.map((path) => `${JSON.stringify(path)}="write"`),
      ...readOnly.map((path) => `${JSON.stringify(path)}="read"`),
      ...denied.map((path) => `${JSON.stringify(path)}="none"`),
    ].join(",")}}`,
    `permissions.${sandboxProfile}.network.enabled=true`,
    `permissions.${sandboxProfile}.network.allow_local_binding=true`,
    `permissions.${sandboxProfile}.network.allow_upstream_proxy=false`,
    `permissions.${sandboxProfile}.network.domains={localhost="allow","127.0.0.1"="allow","::1"="allow","registry.npmjs.org"="allow","nodejs.org"="allow"}`,
    "features.network_proxy=true",
  ].flatMap((value) => ["-c", value]);

export const sandboxCommand = (args: string[]) => [
  "codex",
  "sandbox",
  "-P",
  sandboxProfile,
  "--include-managed-config",
  ...args,
  "--",
];
