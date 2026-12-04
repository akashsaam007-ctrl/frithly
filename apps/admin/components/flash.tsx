/** The one-line result an action sent back in ?msg=. */
export function Flash({ msg }: { msg?: string }) {
  return msg ? <div className="flash" role="status">{msg}</div> : null;
}
