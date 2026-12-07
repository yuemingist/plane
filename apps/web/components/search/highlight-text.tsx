/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import React from "react";
import { splitHighlightSegments } from "./search-helpers";

type Props = {
  text: string;
  tokens: string[];
  className?: string;
};

export function HighlightText({ text, tokens, className }: Props) {
  const segments = splitHighlightSegments(text, tokens);
  let offset = 0;
  const nodes = segments.map((seg) => {
    const startOffset = offset;
    offset += seg.text.length;
    const key = `${startOffset}-${seg.highlighted ? "1" : "0"}-${seg.text}`;
    return seg.highlighted ? (
      <mark key={key} className="bg-amber-500/25 rounded-xs px-0.5 font-medium text-primary">
        {seg.text}
      </mark>
    ) : (
      <React.Fragment key={key}>{seg.text}</React.Fragment>
    );
  });
  return <span className={className}>{nodes}</span>;
}
