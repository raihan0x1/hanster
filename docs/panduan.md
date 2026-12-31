<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./banner-dark.webp">
  <img alt="raihan0x1/hanster — Skill engineering untuk agen AI" src="./banner-light.webp">
</picture>

[![CI](https://img.shields.io/github/actions/workflow/status/raihan0x1/hanster/ci.yml?branch=main&style=flat-square&label=CI&labelColor=121A2E)](https://github.com/raihan0x1/hanster/actions/workflows/ci.yml)

**Hanster Suite** adalah kumpulan mandiri berisi 16 skill engineering untuk agen AI — dirancang untuk mengubah *vibe coding* menjadi praktik rekayasa perangkat lunak yang rapi dan terukur di 6 tahap kerja (`Plan → Design → Build → Test → Deploy → Maintain`), tanpa ketergantungan pada paket skill pihak ketiga.

[Install](#install) · [Mulai cepat](#mulai-cepat) · [Semua 16 skill](#semua-16-skill) · [Guardrails](#guardrails-bawaan) · [English README](../README.md)

---

## Install

Membutuhkan **Node.js 20+** (untuk hooks dan skrip). Pasang Hanster sebagai **satu suite utuh berisi 16 skill** (skill saling menautkan kontrak bersama dan `model-router.mjs` di dalam `skills/ask-hanster/`). Pilih **native plugin** untuk update otomatis, atau **Skills CLI** untuk langsung menautkan skill:

### Claude Code *(update otomatis)*
```bash
/plugin marketplace add raihan0x1/hanster
/plugin install hanster-skills@hanster-skills
```

### Codex *(update otomatis)*
```bash
codex plugin marketplace add raihan0x1/hanster
codex plugin add hanster-skills@hanster-skills
```

### Antigravity *(native plugin: skills + rules + hooks)*
```bash
agy plugin install https://github.com/raihan0x1/hanster
```

### OpenCode / Skills CLI *(agen lain yang kompatibel)*
```bash
npx skills add raihan0x1/hanster -g -a opencode --symlink -y
```

Lihat [Panduan Instalasi & Guard Hooks](./installation.md) untuk perintah update/uninstall, perilaku guard hook (`ask` vs `deny`), dan instalasi symlink lokal untuk kontributor.

---

## Mulai Cepat

1. **Opsional, sekali per repo:** jalankan `/setup-hanster` di dalam proyek kode. Agen mendeteksi stack serta perintah cek yang tersedia, mempertahankan file agen milikmu secara default, lalu menanyakan secara eksplisit apakah **Project Blueprint** mau di-commit ke Git atau disimpan lokal saja lewat `.git/info/exclude`.
2. **Kerja harian:** ketik `/ask-hanster <tugasmu>` saat bingung mulai dari mana atau punya beberapa permintaan sekaligus — atau langsung panggil salah satu dari 16 skill yang cocok.

| Agen | Cara memanggil skill |
| --- | --- |
| **Claude Code & Antigravity** | `/<nama-skill>` (mis. `/ask-hanster`, `/compass`, `/recast`) |
| **Codex** | `$<nama-skill>` (mis. `$ask-hanster`, `$compass`, `$recast`) |
| **OpenCode** | Muat lewat tool `skill`, lalu berikan tugasmu |

---

## Semua 16 Skill

```mermaid
flowchart TB
    subgraph ANY["Kapan Saja — meja depan, setup & latihan"]
        ask(["/ask-hanster<br/>pemandu & jalankan alur"])
        setup(["/setup-hanster<br/>setup sekali per repo"])
        dojo(["/dojo<br/>latihan adaptif"])
    end

    subgraph S1["1. Plan (Rencana)"]
        xray["xray<br/>baca kode & riwayat"]
        compass(["/compass<br/>keputusan, spec & slices"])
    end

    subgraph S2["2. Design (Rancang)"]
        blueprint["blueprint<br/>bentuk kode & modul"]
        canvas(["/canvas<br/>papan layar & alur"])
        recast["recast<br/>web UI & QA"]
        emblem(["/emblem<br/>logo & banner"])
    end

    subgraph S3["3. Build (Bangun)"]
        forge["forge<br/>tulis fitur bertahap"]
        repro["repro<br/>cari bug & ukur cepat"]
    end

    subgraph S4["4. Test (Uji)"]
        prove["prove<br/>buktikan di app asli"]
        verdict["verdict<br/>review kode independen"]
    end

    subgraph S5["5. Deploy (Rilis)"]
        launch(["/launch<br/>PR, rilis & rollback"])
    end

    subgraph S6["6. Maintain (Rawat)"]
        checkup(["/checkup<br/>cek kesehatan repo"])
        evolve(["/evolve<br/>ubah salah jadi aturan"])
    end

    ask -. "arahkan tahap mana saja" .-> xray
    xray --> compass
    xray -. "bug atau lambat" .-> repro
    compass --> blueprint & canvas & recast
    blueprint & canvas & recast --> forge
    forge & repro --> prove & verdict
    prove & verdict --> launch
    launch --> checkup & evolve
    checkup -. "temuan terpilih balik ke Plan" .-> compass

    classDef userTyped fill:#1d4ed8,stroke:#60a5fa,stroke-width:2px,color:#ffffff
    classDef agentAuto fill:#0f766e,stroke:#5eead4,stroke-width:1.5px,color:#ffffff
    classDef stageBox fill:transparent,stroke:#8b949e,stroke-width:1.2px,stroke-dasharray:4 3

    class ask,setup,dojo,compass,canvas,emblem,launch,checkup,evolve userTyped
    class xray,blueprint,recast,forge,repro,prove,verdict agentAuto
    class ANY,S1,S2,S3,S4,S5,S6 stageBox
```

- **Kapsul biru dengan `/` (9 Orchestrator):** Kamu ketik sendiri supaya jalan; `disable-model-invocation: true` menjaga biaya konteks bawaan tetap **nol**.
- **Kotak hijau toska tanpa `/` (7 Worker):** Skill pekerja satu-tugas yang bisa kamu panggil langsung atau dimuat agen saat cocok.

| Tahap | Skill | Tier | Tugas utama |
| --- | --- | --- | --- |
| **Kapan Saja** | [`/ask-hanster`](../skills/ask-hanster/SKILL.md) | Orchestrator | Meja depan, pemecah tugas campur-campur, penjalan alur, penilai tautan skill luar |
| **Kapan Saja** | [`/setup-hanster`](../skills/setup-hanster/SKILL.md) | Orchestrator | Deteksi stack, audit file agen lama, pilihan git-tracking, penulis **Project Blueprint** |
| **Kapan Saja** | [`/dojo`](../skills/dojo/SKILL.md) | Orchestrator | Latihan penguasaan adaptif (read-only): diagnostik cepat, *worked example*, tanya-jawab Socratic, *devil's advocate*, *spaced retrieval* |
| **1. Plan** | [`xray`](../skills/xray/SKILL.md) | Worker | Baca kode (read-only), lacak riwayat git/PR (`why`), riset sumber resmi, diagram bertahap |
| **1. Plan** | [`/compass`](../skills/compass/SKILL.md) | Orchestrator | Pertajam ide kabur, wawancara keputusan, rawat `GLOSSARY.md` & ADR, dan potong spec + tugas vertikal |
| **2. Design** | [`blueprint`](../skills/blueprint/SKILL.md) | Worker | Bentuk data dulu, antarmuka modul dalam, bandingkan 2–3 rancangan, prototipe logika buangan |
| **2. Design** | [`/canvas`](../skills/canvas/SKILL.md) | Orchestrator | Petakan semua layar, keadaan & alur dari kode stack apa pun, buktikan tiap tombol dengan diklik, rancang alur baru di satu papan offline sebelum ngoding |
| **2. Design** | [`recast`](../skills/recast/SKILL.md) | Worker | Audit & desain web UI/UX lintas 3 permukaan (6 style landing page, app, docs), prototipe HTML offline, QA browser |
| **2. Design** | [`/emblem`](../skills/emblem/SKILL.md) | Orchestrator | Aset visual merek statis: logo, emblem, banner README terang/gelap (`1600x400`), kartu OG (`1280x640`), QA visual 4-gate |
| **3. Build** | [`forge`](../skills/forge/SKILL.md) | Worker | Perubahan paling kecil yang tuntas, TDD red→green di seam, opsional worktree paralel |
| **3. Build** | [`repro`](../skills/repro/SKILL.md) | Worker | Debug wajib reproduksi gagal dulu, uji ulang asumsi setelah 2 gagal, benchmark A/B terukur |
| **4. Test** | [`prove`](../skills/prove/SKILL.md) | Worker | Bukti langsung di app asli, cek celah tes & mutasi, pembuat harness lokal `verify-<app>` |
| **4. Test** | [`verdict`](../skills/verdict/SKILL.md) | Worker | Review kode independen (read-only) 6 dimensi + kepatuhan spec, bukti blast radius & keamanan |
| **5. Deploy** | [`/launch`](../skills/launch/SKILL.md) | Orchestrator | Deskripsi PR padat bukti visual, rawat CI/review, wizard bash langkah manual, rencana rollback |
| **6. Maintain** | [`/checkup`](../skills/checkup/SKILL.md) | Orchestrator | Audit kesehatan seluruh repo (read-only), daftar utang `shortcut:`, survei modul, triage bug |
| **6. Maintain** | [`/evolve`](../skills/evolve/SKILL.md) | Orchestrator | Tinjau sesi lama dan memori, cegah kesalahan berulang dengan pemeriksaan otomatis, pangkas aturan usang, atau susun dan perbarui skill gaya kerja pribadi `<handle>-mode` |

<details>
<summary><strong>Contoh prompt &amp; tautan referensi lengkap semua 16 skill</strong></summary>

#### Kapan Saja
- **`/ask-hanster`** — *Dipakai saat* bingung mulai dari mana, punya tugas campur-campur, atau ingin menilai tautan skill dari GitHub luar.
  - **Contoh:** `/ask-hanster Benerin bug kupon checkout, tambah ekspor faktur CSV, lalu cek apa yang bermasalah di repo ini.`
  - **Referensi:** [Peta Suite](../skills/ask-hanster/references/suite-map.md) · [Kontrak Brief](../skills/ask-hanster/references/brief-contract.md) · [Disiplin Worker](../skills/ask-hanster/references/worker.md) · [Adaptor Harness](../skills/ask-hanster/references/harness-adapter.md) · [Batas Fase](../skills/ask-hanster/references/phase-boundaries.md) · [Mode & Return](../skills/ask-hanster/references/modes-and-return.md) · [Model Router](../skills/ask-hanster/references/model-router.md)
- **`/setup-hanster`** — *Dipakai saat* setup repo baru atau merapikan file agen tumpang tindih; bertanya eksplisit file mana yang dibuat/dipertahankan/dihapus dan apakah mau di-commit atau disimpan lokal via `.git/info/exclude`.
  - **Contoh:** `/setup-hanster Setup repo toko buku ini, pertahankan CODING_STANDARDS.md, dan simpan file Hanster lokal saja.`
  - **Referensi:** [Template Blueprint](../skills/setup-hanster/references/blueprint-templates.md) · [Standar Melemah](../skills/setup-hanster/references/weakened-standards.md)
- **`/dojo`** — *Dipakai saat* kamu ingin benar-benar menguasai bagian kode proyek atau konsep engineering lewat latihan adaptif, bukan sekadar jawaban sekali lewat (murni baca-saja, tanpa bar skor).
  - **Contoh:** `/dojo Latih aku soal cara kerja model router dan edge case fallback kuota di repo ini.`

#### 1. Plan (Rencana)
- **`xray`** — *Dipakai sebelum* menyentuh kode yang belum dikenal atau menanyakan cara kerja & sejarah kode (murni baca-saja).
  - **Contoh:** `Pakai xray untuk jelaskan cara hitung pajak faktur dan kenapa tarif pajak disimpan per item.`
- **`/compass`** — *Dipakai sebelum* membuat fitur baru atau perubahan kabur untuk membereskan keputusan, menyusun spec berbasis seam, dan memotong tugas vertikal sebelum ngoding.
  - **Contoh:** `/compass Kita mau tambah langganan per kursi tim; selesaikan aturan upgrade tengah bulan lalu potong tugas di .scratch/seat-billing.`
  - **Referensi:** [Format Domain & ADR](../skills/compass/references/domain-formats.md) · [Kuesioner](../skills/compass/references/questionnaire.md) · [Template Slice](../skills/compass/references/slice-templates.md)

#### 2. Design (Rancang)
- **`blueprint`** — *Dipakai saat* kode baru menyentuh banyak modul, berbagi state, atau mahal untuk dibongkar nanti.
  - **Contoh:** `Pakai blueprint untuk rancang modul antrean notifikasi yang mendukung email dan webhook.`
  - **Referensi:** [Pola Desain](../skills/blueprint/references/design-patterns.md)
- **`/canvas`** — *Dipakai saat* mau melihat bagaimana layar aplikasi saling tersambung dan apa yang dikerjakan tiap tombol, atau menyepakati alur baru sebelum dikoding. Petanya di `docs/flow.md`; papannya tetap di laptopmu.
  - **Contoh:** `/canvas Petakan alur checkout, lalu gambar apa yang terjadi kalau pembayaran gagal.`
  - **Referensi:** [Peta alur](../skills/canvas/references/flow-map.md) · [Rancang alur](../skills/canvas/references/plan-flow.md) · [Bangun alur](../skills/canvas/references/build-flow.md)
- **`recast`** — *Dipakai untuk* audit web UI/UX, pilot redesain, landing page, prototipe HTML interaktif offline, dan QA di browser nyata.
  - **Contoh:** `Pakai recast untuk audit halaman Pesanan di mode gelap, tes tombol Escape/Enter pada menu jumlah baris, laporkan temuan saja.`
  - **Referensi:** [Audit & arah](../skills/recast/references/audit-and-direction.md) · [Sintesis kreatif](../skills/recast/references/creative-synthesis.md) · [Design First](../skills/recast/references/design-before-code.md) · [Resep craft](../skills/recast/references/senior-craft-recipes.md) · [Landing pages](../skills/recast/references/persuade-pages.md) · [Layar aplikasi](../skills/recast/references/app-screens.md) · [Gerak & rasa](../skills/recast/references/motion-and-feel.md) · [Foto](../skills/recast/references/photos.md) · [Revisi & rollout](../skills/recast/references/revision-and-rollout.md) · [QA critic](../skills/recast/references/stateful-qa-critic.md)
- **`/emblem`** — *Dipakai untuk* aset visual merek statis: logo, emblem, banner README terang/gelap (`1600x400`), kartu OG (`1280x640`), dan maskot dengan QA visual 4-gate.
  - **Contoh:** `/emblem Buat banner README 1600x400 varian terang & gelap plus emblem die-cut untuk repo CLI ini.`

#### 3. Build (Bangun)
- **`forge`** — *Dipakai saat* spesifikasi sudah jelas dan siap menulis kode produksi dengan potongan vertikal red→green.
  - **Contoh:** `Pakai forge untuk kerjakan potongan tugas 01 langganan tim di seam layanan tagihan.`
  - **Referensi:** [Disiplin Pengujian](../skills/forge/references/testing-discipline.md) · [Catatan Eksekusi](../skills/forge/references/execution-notes.md)
- **`repro`** — *Dipakai untuk* bug, tes flaky, regresi, atau proses lambat (wajib bukti gagal sebelum menebak penyebab).
  - **Contoh:** `Pakai repro untuk cari kenapa ekspor faktur CSV menghilangkan baris kalau nama pelanggan punya koma.`
  - **Referensi:** [Checklist Benchmark](../skills/repro/references/benchmark-checklist.md) · [Hillclimb](../skills/repro/references/hillclimb.md)

#### 4. Test (Uji)
- **`prove`** — *Dipakai setelah* ngoding untuk membuktikan fitur jalan di CLI, server, atau browser asli serta mengecek celah tes pada diff.
  - **Contoh:** `Pakai prove untuk buktikan endpoint ekspor CSV di server lokal yang menyala dan cek celah tes.`
  - **Referensi:** [Panduan Verify Harness](../skills/prove/references/verify-harness-guide.md)
- **`verdict`** — *Dipakai sebelum* merge untuk review kode independen 6 dimensi + kepatuhan spec (murni baca-saja).
  - **Contoh:** `Pakai verdict untuk review cabang seat-billing terhadap main dan spec di .scratch/seat-billing/spec.md.`
  - **Referensi:** [Rubrik Review](../skills/verdict/references/review-rubric.md)

#### 5. Deploy (Rilis)
- **`/launch`** — *Dipakai setelah* `prove` dan `verdict` lolos untuk menyusun PR padat bukti visual, merawat CI/review, dan menyiapkan rollback.
  - **Contoh:** `/launch Siapkan deskripsi PR, checklist rilis, dan langkah rollback untuk cabang seat-billing.`
  - **Referensi:** [Template Rilis](../skills/launch/references/release-templates.md)

#### 6. Maintain (Rawat)
- **`/checkup`** — *Dipakai berkala* atau saat memegang repo lama untuk audit kualitas, daftar utang `shortcut:`, dan triage bug secara baca-saja.
  - **Contoh:** `/checkup Audit repo API toko buku ini dan daftarkan catatan shortcut yang belum punya syarat upgrade.`
  - **Referensi:** [Checklist Audit](../skills/checkup/references/audit-checklist.md)
- **`/evolve`** — *Dipakai setelah* kesalahan berulang (minimal 2 kali) untuk mengubah pelajaran jadi pagar mekanis dan memangkas aturan usang, atau untuk menyusun/memperbarui skill gaya kerja pribadi `<handle>-mode`.
  - **Contoh:** `/evolve Tiga PR bulan ini lupa filter tenant di query baru; ubah jadi pagar otomatis dan pangkas baris basi di AGENTS.md.`
  - `/evolve ruminate` mencari masukan yang berulang di beberapa sesi. `/evolve meditate` mencocokkan memori dengan kode dan instruksi skill. Keduanya bisa memakai laporan lokal dari layanan memori yang terhubung dan meminta persetujuan sebelum mengubah apa pun.
  - **Referensi:** [Tinjauan proyek](../skills/evolve/references/retrospective.md) · [Hierarki Pagar](../skills/evolve/references/gate-hierarchy.md) · [Eval & Mode](../skills/evolve/references/eval-and-mode.md) · [Sumber Sesi](../skills/evolve/references/session-sources.md)

</details>

---

## Guardrails Bawaan

Aturan singkat dan pagar pengaman mekanis ditaruh di luar menu skill supaya tidak membebani konteks:

- **[`rules/AGENTS.md`](../rules/AGENTS.md)** — aturan global ringkas: tangga perubahan paling kecil yang tuntas, konvensi utang `shortcut:`, debugging berbasis bukti, Stop Point, dan mode Unattended / AFK.
- **[`scripts/codebase-map.mjs`](../scripts/codebase-map.mjs)** — peta ekspor kode `<2KB` tanpa dependensi yang dijalankan saat `SessionStart` agar agen memakai ulang kode yang sudah ada terlebih dahulu.
- **[`hooks/`](../hooks/)** — guard hook deterministik lintas 4 agen: `deny` keras *fail-open* untuk baca secret/Keychain (`guard-secrets.mjs`) dan hapus root/home; `ask` interaktif di Claude Code (`deny` di Codex, Antigravity, OpenCode) untuk hapus file di luar workspace (`guard-delete-outside.mjs`), push langsung ke `main`/force-push (`guard-protected-push.mjs`), perubahan WSL sparse/`.wslconfig` dan format disk (`guard-wsl-disk.mjs`), serta eksekusi agen headless (`guard-headless-agents.mjs`, *fail-closed* saat input rusak atau skrip tak terbaca).
- **[Stack Guides](../skills/ask-hanster/references/stack-guides/)** — referensi on-demand (`typescript-react`, `python`, `postgres-supabase`, `rust`) yang hanya dibaca saat menyentuh stack terkait, tanpa menambah menu skill global.

---

## Kontribusi & Arsitektur

<details>
<summary><strong>Struktur folder, instalasi dev lokal, tes &amp; catatan arsitektur</strong></summary>

### Struktur repo
- `skills/` — seluruh 16 skill (`SKILL.md`, `agents/openai.yaml`, dan opsional `references/` / `scripts/`).
- `rules/` — aturan global ringkas (`rules/AGENTS.md`).
- `hooks/` — lifecycle hooks untuk 4 agen dan plugin guard OpenCode.
- `scripts/` — khusus skrip operasional (`install.mjs` untuk symlink lokal, `codebase-map.mjs` untuk runtime, dan `headless-batch.mjs` untuk batch runner Claude dengan batas keras; pemeriksa kuota/routing baca-saja `model-router.mjs` ada di `skills/ask-hanster/scripts/`).
- `tests/` — cek konsistensi Suite, tes perilaku, cek Playwright Recast, dan probe guard CLI.
- `docs/` — panduan pengguna ([`panduan.md`](./panduan.md), [`installation.md`](./installation.md)), banner, dan catatan keputusan arsitektur internal ([`docs/adr/`](./adr/)).

### Instalasi symlink lokal (untuk kontributor)
```bash
node scripts/install.mjs --dry-run
node scripts/install.mjs --with-global-rule --with-hooks
```

### Jalankan pengecekan
Dari clone repo ini (lihat [workflow CI](../.github/workflows/ci.yml) untuk setup Playwright/Chromium):
```bash
node tests/check-suite.mjs
node tests/test-hanster.mjs
node tests/check-recast.mjs
node tests/check-canvas.mjs
```

### Referensi arsitektur
- [Glossary](../GLOSSARY.md) · [Recast Constraints](../CONSTRAINTS.md) · [Architecture Decision Records](./adr/)

</details>

---

## Lisensi & Kredit

Seluruh skill, aturan, hooks, skrip, tes, dan dokumentasi asli di `raihan0x1/hanster` berlisensi MIT — lihat [`LICENSE`](../LICENSE). Seluruh atribusi sumber terbuka pihak ketiga, teks lisensi, dan ringkasan modifikasi (mencakup ide yang disintesis dari `ponytail`, `mattpocock/skills`, `pstack`, `super-board`, `addyosmani/agent-skills`, `obra/superpowers`, dan referensi UI craft di `recast`) disatukan dalam [`NOTICE.md`](../NOTICE.md).
