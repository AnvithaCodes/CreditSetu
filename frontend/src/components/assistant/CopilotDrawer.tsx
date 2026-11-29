import { useTranslation } from "react-i18next";
import { Drawer } from "../ui";
import { SetuCopilot } from "./SetuCopilot";

export function CopilotDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Drawer open={open} onClose={onClose} title={t("copilot.name")}>
      <SetuCopilot layout="drawer" onCloseDrawer={onClose} />
    </Drawer>
  );
}
