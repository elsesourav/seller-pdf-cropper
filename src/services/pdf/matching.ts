import type {
  DuplicatePageInfo,
  PageFingerprint,
  UploadedPdfFile,
} from "@/types";

export function extractOrderId(text: string): string | null {
  const longMatch = text.match(/\bOD\d{6,}\b/i);
  if (longMatch) return longMatch[0].toUpperCase();

  const spacedOdMatch = text.match(/\bOD\s+(\d{6,})\b/i);
  if (spacedOdMatch) return `OD${spacedOdMatch[1]}`;

  const anyOd = text.match(/\bOD\d+\b/i);
  if (anyOd) return anyOd[0].toUpperCase();

  // Rescue split text spans (e.g., "OD 4392 37687938616100") without false positives
  const compactMatch = text.replace(/\s+/g, "").match(/OD(\d{10,24})/i);
  if (compactMatch) return `OD${compactMatch[1]}`;

  const labeledOrder = text.match(
    /\bOrder\s*(?:ID|No\.?|Number)?\s*[:#-]?\s*([A-Z0-9-]{6,})\b/i,
  );
  if (labeledOrder?.[1] && /\d{4,}/.test(labeledOrder[1])) {
    return labeledOrder[1].toUpperCase();
  }

  return null;
}

/**
 * Extracts a courier AWB / tracking number from shipping label text
 * (e.g., Flipkart `AWB No. FMPP4498876570`, `FMPC...`, Shadowfax `SF...F`,
 * or numeric courier AWBs), returning null when absent (such as bill-only pages).
 */
export function extractAwbNo(text: string): string | null {
  const labeledMatch = text.match(
    /\bA\s*WB\s*(?:No\.?|Number|#)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{7,23})\b/i,
  );
  if (labeledMatch?.[1] && /\d{6,}/.test(labeledMatch[1])) {
    return labeledMatch[1].toUpperCase();
  }

  const spacedLabeledMatch = text.match(
    /\bA\s*WB\s*(?:No\.?|Number|#)?\s*[:#-]?\s*([A-Z]{2,5})\s+(\d{7,18}[A-Z]?)\b/i,
  );
  if (spacedLabeledMatch) {
    return `${spacedLabeledMatch[1]}${spacedLabeledMatch[2]}`.toUpperCase();
  }

  const compact = text.replace(/\s+/g, "");
  const compactLabeled = compact.match(
    /AWB(?:No\.?|Number|#)?[:#-]?(FMP[A-Z]\d{8,}|SF\d{8,}[A-Z]?|\d{10,18})/i,
  );
  if (compactLabeled?.[1]) {
    return compactLabeled[1].toUpperCase();
  }

  // Fallback for Flipkart/Ekart or Shadowfax tracking IDs when "AWB No." text is clipped
  const fmpMatch = text.match(/\bFMP[A-Z]\d{8,}\b/i);
  if (fmpMatch) return fmpMatch[0].toUpperCase();

  const compactFmp = compact.match(/FMP[A-Z]\d{8,}/i);
  if (compactFmp) return compactFmp[0].toUpperCase();

  const sfMatch = text.match(/\bSF\d{9,14}[A-Z]\b/i);
  if (sfMatch) return sfMatch[0].toUpperCase();

  return null;
}

/**
 * O(1) AWB & Order-ID index supporting 10,000+ pages with minimal memory overhead.
 * Matches by AWB No. when both pages carry AWBs (preserving multi-parcel orders),
 * and falls back to Order ID when either side has no AWB (e.g., cropped Bills/Invoices).
 */
export class PageFingerprintMatcher {
  private awbNos = new Set<string>();
  private allOrderIds = new Set<string>();
  private awbLessOrderIds = new Set<string>();

  add(fp: PageFingerprint): void {
    if (fp.awbNo) {
      this.awbNos.add(fp.awbNo);
    } else if (fp.orderId) {
      this.awbLessOrderIds.add(fp.orderId);
    }
    if (fp.orderId) {
      this.allOrderIds.add(fp.orderId);
    }
  }

  hasMatch(fp: PageFingerprint): string | null {
    if (fp.awbNo) {
      if (this.awbNos.has(fp.awbNo)) {
        return fp.awbNo;
      }
      if (fp.orderId && this.awbLessOrderIds.has(fp.orderId)) {
        return fp.orderId;
      }
      return null;
    }
    if (fp.orderId) {
      return this.allOrderIds.has(fp.orderId) ? fp.orderId : null;
    }
    return null;
  }
}

/**
 * Keeps only the first occurrence of every Order ID across all uploaded files AND
 * across pages inside each individual file, preserving original file/page order.
 */
export function filterUniqueOrderPages(
  files: UploadedPdfFile[],
  fingerprintsByKey: Map<string, PageFingerprint>,
): {
  keptPagesByFile: Map<string, number[]>;
  keptTotal: number;
  duplicateDetails: DuplicatePageInfo[];
} {
  const seenMatcher = new PageFingerprintMatcher();
  const duplicateDetails: DuplicatePageInfo[] = [];
  const keptPagesByFile = new Map<string, number[]>();
  let keptTotal = 0;

  for (const file of files) {
    for (let idx = 0; idx < file.pageCount; idx++) {
      const fp = fingerprintsByKey.get(`${file.id}:${idx}`);
      if (fp) {
        const matchedKey = seenMatcher.hasMatch(fp);
        if (matchedKey) {
          duplicateDetails.push({
            fileName: file.name,
            pageNumber: idx + 1,
            matchedKey,
          });
          continue;
        }
        seenMatcher.add(fp);
      }

      let list = keptPagesByFile.get(file.id);
      if (!list) {
        list = [];
        keptPagesByFile.set(file.id, list);
      }
      list.push(idx);
      keptTotal++;
    }
  }

  return { keptPagesByFile, keptTotal, duplicateDetails };
}
