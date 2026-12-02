/// <reference types="vite/client" />

declare module "virtual:locale-meta" {
  const meta: Record<string, { translation_reviewed?: string } | null>;
  export default meta;
}
