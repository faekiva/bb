import type { ReactElement, ReactNode } from "react";
import type { ActionMenuSurface } from "@/components/ui/action-menu-items";
import { CompactLongPressMenu } from "@/components/ui/compact-long-press-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useIsCompactViewport } from "@/components/ui/hooks/use-compact-viewport";

export function ResponsiveContextMenu({
  label,
  disabled = false,
  items,
  children,
}: {
  label: string;
  disabled?: boolean;
  items: (surface: ActionMenuSurface) => ReactNode;
  children: ReactElement;
}) {
  if (useIsCompactViewport()) {
    return (
      <CompactLongPressMenu
        label={label}
        disabled={disabled}
        items={items("dropdown")}
      >
        {children}
      </CompactLongPressMenu>
    );
  }
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild disabled={disabled}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={label}>
        {items("context")}
      </ContextMenuContent>
    </ContextMenu>
  );
}
