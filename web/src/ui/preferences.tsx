import { Check, Globe, Monitor, Moon, Sun } from "lucide-react";

import { m } from "../paraglide/messages";
import {
  getLocale,
  type Locale,
  locales,
  setLocale,
} from "../paraglide/runtime";
import {
  type ColorScheme,
  setColorScheme,
  useColorScheme,
} from "./colorScheme";
import { ActionIcon, type ActionIconProps } from "./kit/ActionIcon";
import { Button } from "./kit/Button";
import { DropdownMenu } from "./kit/DropdownMenu";
import { Select } from "./kit/Select";
import { localeLabel } from "./labels";

const SCHEMES: { value: ColorScheme; icon: typeof Sun; label: () => string }[] =
  [
    { value: "system", icon: Monitor, label: m.account_color_scheme_system },
    { value: "light", icon: Sun, label: m.account_color_scheme_light },
    { value: "dark", icon: Moon, label: m.account_color_scheme_dark },
  ];

function chooseLocale(locale: Locale) {
  if (locale !== getLocale()) void setLocale(locale);
}

export function LanguageMenu() {
  const current = getLocale();
  return (
    <DropdownMenu
      items={locales.map((locale) => ({
        key: locale,
        label: localeLabel(locale),
        icon: locale === current ? Check : undefined,
        onClick: () => chooseLocale(locale),
      }))}
    >
      <Button icon={Globe} iconPosition="end" type="text">
        {localeLabel(current)}
      </Button>
    </DropdownMenu>
  );
}

export function ColorSchemeMenu({ size }: { size?: ActionIconProps["size"] }) {
  const scheme = useColorScheme();
  const current = SCHEMES.find((each) => each.value === scheme)!;
  return (
    <DropdownMenu
      items={SCHEMES.map((each) => ({
        key: each.value,
        label: each.label(),
        icon: each.value === scheme ? Check : each.icon,
        onClick: () => setColorScheme(each.value),
      }))}
    >
      <ActionIcon
        icon={current.icon}
        size={size}
        title={m.account_color_scheme()}
      />
    </DropdownMenu>
  );
}

export function LanguageSelect() {
  return (
    <Select<Locale>
      aria-label={m.account_language()}
      value={getLocale()}
      options={locales.map((locale) => ({
        value: locale,
        label: localeLabel(locale),
      }))}
      onChange={chooseLocale}
    />
  );
}

export function ColorSchemeSelect() {
  const scheme = useColorScheme();
  return (
    <Select<ColorScheme>
      aria-label={m.account_color_scheme()}
      value={scheme}
      options={SCHEMES.map((each) => ({
        value: each.value,
        label: each.label(),
      }))}
      onChange={setColorScheme}
    />
  );
}
