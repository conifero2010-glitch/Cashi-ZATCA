export function listenerHosts(bound: string, lanAddress: () => string) {
  if (bound === "0.0.0.0" || bound === "::") return { renderer: "localhost", manager: lanAddress() };
  const host = bound.includes(":") ? "[" + bound + "]" : bound;
  return { renderer: bound === "127.0.0.1" || bound === "::1" ? "localhost" : host, manager: host };
}
