import { useTranslation } from "react-i18next";

export function usePlatformText() {
  const { t } = useTranslation();
  const labels = t("platformText", { returnObjects:true, defaultValue:{} }) as unknown as Record<string,string>;
  return (text: string) => labels?.[text] ?? text;
}
