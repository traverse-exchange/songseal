import { formatSnrDb, type AudioIntegrityReport, type IntegrityCheck } from "./audio-integrity";

function checkLabel(check: IntegrityCheck | "skipped"): string {
  if (check === "skipped") return "Skipped";
  return check === "pass" ? "Pass" : "Fail";
}

function checkClass(check: IntegrityCheck | "skipped"): string {
  if (check === "skipped") return "integrity-skip";
  return check === "pass" ? "integrity-pass" : "integrity-fail";
}

export function integritySummaryBadge(report: AudioIntegrityReport): {
  text: string;
  kind: "pass" | "warn" | "fail";
} {
  const checks = [
    report.sampleRatePreserved,
    report.channelsPreserved,
    report.durationPreserved,
    report.lsbOnlyChanges,
    report.deviationWithinBounds,
    report.payloadAuthenticated === "skipped" ? "pass" : report.payloadAuthenticated,
  ] as IntegrityCheck[];
  const failed = checks.filter((c) => c === "fail").length;
  if (failed > 0) {
    return { text: `${failed} check${failed === 1 ? "" : "s"} need attention`, kind: "fail" };
  }
  if (report.payloadAuthenticated === "pass") {
    return { text: "Integrity verified", kind: "pass" };
  }
  return { text: "Format checks passed", kind: "pass" };
}

export function renderIntegrityReportHtml(report: AudioIntegrityReport): string {
  const rows: { label: string; value: string; check?: IntegrityCheck | "skipped" }[] = [
    { label: "Sample rate", value: report.sampleRatePreserved, check: report.sampleRatePreserved },
    { label: "Channels", value: report.channelsPreserved, check: report.channelsPreserved },
    { label: "Duration / sample count", value: report.durationPreserved, check: report.durationPreserved },
    {
      label: "Payload authenticated",
      value: checkLabel(report.payloadAuthenticated),
      check: report.payloadAuthenticated,
    },
    {
      label: "LSB-only changes",
      value: report.lsbOnlyChanges,
      check: report.lsbOnlyChanges,
    },
    {
      label: `Max sample deviation (≤ ${report.maxSampleDeviation <= 1 ? "1" : "!"})`,
      value: `${report.maxSampleDeviation} LSB`,
      check: report.deviationWithinBounds,
    },
    { label: "SNR", value: formatSnrDb(report.snrDb) },
    {
      label: "Samples changed",
      value: `${report.changedSampleCount.toLocaleString()} / ${report.totalSampleCount.toLocaleString()} (${report.changedSamplePercent.toFixed(2)}%)`,
    },
    {
      label: "File size",
      value:
        report.originalBytes && report.encodedBytes
          ? `${formatBytes(report.originalBytes)} → ${formatBytes(report.encodedBytes)}`
          : "—",
    },
  ];

  const items = rows
    .map((row) => {
      const checkAttr = row.check ? ` data-check="${row.check}"` : "";
      const className = row.check ? ` ${checkClass(row.check)}` : "";
      const display =
        row.check && row.value !== "pass" && row.value !== "fail"
          ? `${row.value} · ${checkLabel(row.check)}`
          : row.check
            ? checkLabel(row.check)
            : row.value;
      return `<li class="integrity-row${className}"${checkAttr}><span>${row.label}</span><strong>${display}</strong></li>`;
    })
    .join("");

  return `<ul class="integrity-metrics">${items}</ul>`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}