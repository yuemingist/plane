/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { ThemeProvider } from "next-themes";
import { useMatches } from "react-router";
// components
import { TranslationProvider } from "@plane/i18n";
import { AppProgressBar } from "@/lib/b-progress";
import { InstanceProvider } from "@/lib/instance-provider";
import { StoreProvider } from "@/lib/store-provider";
import { ToastProvider } from "@/lib/toast-provider";

type RouteHandleWithBypass = {
  bypassInstanceProvider?: boolean;
};

export function GuestViewProviders({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider themes={["light", "dark"]} defaultTheme="system" enableSystem>
      <TranslationProvider>{children}</TranslationProvider>
    </ThemeProvider>
  );
}

export function StandardAppProviders({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider themes={["light", "dark"]} defaultTheme="system" enableSystem>
      <StoreProvider>
        <AppProgressBar />
        <TranslationProvider>
          <ToastProvider>
            <InstanceProvider>{children}</InstanceProvider>
          </ToastProvider>
        </TranslationProvider>
      </StoreProvider>
    </ThemeProvider>
  );
}

function RouterAwareAppProviders({ children }: { children: React.ReactNode }) {
  const matches = useMatches();
  const shouldBypass = matches.some((match) =>
    Boolean((match.handle as RouteHandleWithBypass | undefined)?.bypassInstanceProvider)
  );

  if (shouldBypass) {
    return <GuestViewProviders>{children}</GuestViewProviders>;
  }

  return <StandardAppProviders>{children}</StandardAppProviders>;
}

export function AppProviders({
  children,
  bypassInstanceProvider,
}: {
  children: React.ReactNode;
  bypassInstanceProvider?: boolean;
}) {
  if (bypassInstanceProvider === true) {
    return <GuestViewProviders>{children}</GuestViewProviders>;
  }

  if (bypassInstanceProvider === false) {
    return <StandardAppProviders>{children}</StandardAppProviders>;
  }

  return <RouterAwareAppProviders>{children}</RouterAwareAppProviders>;
}
