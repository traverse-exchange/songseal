# Runtime qualification and signing readiness

Internal QA only. No release tags, credentials, or publishing. Build success is not runtime security assurance.

Automated browser/Electron smoke exercises tabs, demo audio, rejected fetch and renderer preferences. Request observation begins after Electron window creation; it does not prove cold-start or native process network isolation. Simulator/emulator launch checks do not prove bridge rendering, vault behavior or physical-device isolation. Run the issue #13 manual matrix with process-attributed DNS/TCP capture, v1–4 recovery, wrong password, malformed WAV, vault lock/commit races, background/resume and file sharing. Record source SHA, artifact SHA256, OS, architecture and redacted logs.

Signing: Windows requires trusted Authenticode certificate and timestamp; verify Get-AuthenticodeSignature. macOS requires Developer ID Application, hardened runtime, notarization and stapling; verify codesign and spctl. Android requires owner-controlled release keystore and apksigner verification; debug APK is internal only. iOS requires Apple team, provisioning and distribution signing for physical devices. Never commit credentials; use protected release environments only after owner approval.

Audit reports cover npm advisories, not complete native or Electron vulnerability coverage. Review production and dev findings, SBOM licenses, native dependencies and final provenance. Remove temporary RC workflows before merge.

First run f47ea25: iOS launch passed; Android KVM unavailable; Playwright 1.58.2 unsupported on Ubuntu 26.04. Pin Ubuntu 24.04 and enable KVM. Audit artifact 17378732721 SHA256 f74074efaf34bc18f0408069f414fef21e6d84334943f0480a712941c542bedd: 0 production, 12 moderate and 1 high full-tree package findings. tar affected through 8.0.1; investigate compatible lockfile update to >=8.0.2; no forced downgrade or gate waiver. Release blocked.
