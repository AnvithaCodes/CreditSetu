import { createContext, useContext, type ReactNode } from "react";
import { useAuth } from "../auth";
import { useResource, type User } from "./client";

type Identity = ReturnType<typeof useResource<User>>;
const Access = createContext<Identity | null>(null);

export function PlatformAccess({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  return <IdentityScope key={session?.id ?? "anonymous"} enabled={Boolean(session)}>{children}</IdentityScope>;
}

function IdentityScope({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const identity = useResource<User>(enabled ? "/auth/me" : null);
  return <Access.Provider value={identity}>{children}</Access.Provider>;
}

export function usePlatformAccess() {
  return useContext(Access);
}
