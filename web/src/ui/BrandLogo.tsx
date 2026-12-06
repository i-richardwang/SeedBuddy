import type { ComponentPropsWithoutRef } from "react";

import { m } from "../paraglide/messages";
import { cn } from "./kit/cn";
import { LogoTile } from "./kit/LogoTile";
import { Text } from "./kit/Text";

export function BrandLogo({
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<"span">, "children" | "style">) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block shrink-0 bg-current mask-[url(/logo.svg)] mask-center mask-contain mask-no-repeat",
        className,
      )}
      {...props}
    />
  );
}

export function AppBrand() {
  return (
    <span className="flex items-center gap-2.5">
      <LogoTile>
        <BrandLogo />
      </LogoTile>
      <Text as="span" weight="semibold">
        {m.app_name()}
      </Text>
    </span>
  );
}
