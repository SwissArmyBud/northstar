import { useEffect, useState } from "preact/hooks";

/** Minimal hash router: "#/accounts/2" -> ["accounts", "2"]. */
export function useRoute(): string[] {
  const read = () => window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const [parts, setParts] = useState(read);
  useEffect(() => {
    const onChange = () => {
      setParts(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return parts;
}

export const href = (...parts: (string | number)[]) => "#/" + parts.join("/");
