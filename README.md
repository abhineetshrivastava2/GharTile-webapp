# Ghartile — Business Dashboard & GST Quotation Suite

A full-stack business dashboard and GST quotation management web application designed in a **red (`#DC2626`), black (`#0F0F12`), and white (`#FFFFFF`)** theme.

## Overview
- **8 Modules**: Dashboard, Quotations, Products, Categories, Customers, Reports, Staff & Access, and Settings.
- **6 Core Product Categories**: `Tiles`, `Grout`, `Kitchen sink`, `Epoxy Grout`, `Tap`, and `Tiles adhesive`.
- **Single-server full-stack architecture**: Express.js REST API + embedded SQLite (`sql.js`) serving a responsive single-page frontend.

## Features
- **Authentication & Role-Based Access Control (RBAC)**:
  - JWT authentication (7-day expiry) with `bcryptjs` password hashing and server-enforced permissions (`createQuote`, `editProducts`, `editPrice`, `deleteQuotes`, `viewReports`, `manageStaff`, `editSettings`).
  - Role presets (`Admin`, `Sales Manager`, `Sales Staff`), per-staff maximum discount caps enforced on the server, and price-override restrictions.
  - Production-ready login screen (no pre-filled credentials or quick-fill buttons exposed).
- **2–3 Minute GST Quotation Builder**:
  - Saved customer lookup with automatic customer creation when saving a new normalized mobile number.
  - Server-generated unique sequential quote numbers (configurable prefix & sequence).
  - Automatic calculations for gross amount, item-level & extra (`%` or flat) discounts, `CGST + SGST` / `IGST`, and round-off.
  - Toggleable **Live Mini Quote Preview** that updates as you edit.
  - **Tile Area Calculator** for Tiles items (`Length × Width`, `0% / 5% / 10%` wastage, box coverage) to auto-fill exact `Sq. Ft` or `Box` quantities.
  - **`−` / `+` quantity steppers**, inline discount-cap warnings, **drag-and-drop row reordering** (reflected in PDF/Excel), and **Undo Remove** toast.
- **Exports & Sharing**:
  - One-click **Print Preview**, branded **PDF export** (jsPDF + AutoTable), formatted **Excel (`.xlsx`) export** (SheetJS) for both individual quotations and summary reports, and **WhatsApp sharing** with dynamic templates (*New Quote*, *Gentle Follow-up*, *Approved Thank You*).
- **Global Quick Search (`Ctrl+K` / `Cmd+K`)**:
  - Keyboard-navigable command palette searching Products, Customers (jump straight to a new quote), and Quotations in real time.
- **Interactive Product Catalogue**:
  - Click-to-zoom image lightbox, color-coded stock status pills (`In Stock` / `Low Stock` / `Out of Stock`), quick **`+ Add to Draft Quote`** action, and **drag-and-drop image upload** (JPG/PNG/WebP, max 5 MB via Multer) with live preview.
- **Interactive Dashboard & Reports**:
  - Animated KPI count-ups, clickable KPI cards and chart segments to drill down into filtered Quotations or Products, recent quotations table, status-filtered reports, staff sales chart, top quoted products, and Excel report export.
- **Quotation Lifecycle**:
  - One-click status transition pills (`Draft`, `Sent`, `Approved`, `Rejected`) with instant feedback.
- **Company Settings**:
  - Logo upload/preview, tagline, GSTIN, phone, email, address, tax mode (`CGST+SGST` / `IGST`), default GST %, quote prefix, validity days, bank details, and terms & conditions.
- **UX & Security**:
  - Security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, `x-powered-by` disabled).
  - Safe error handling (no stack traces leaked to clients), loading skeletons, custom in-app confirmation modals, and responsive layout with zero horizontal overflow.

## Tech Stack
| Layer | Technologies |
| :--- | :--- |
| **Backend** | Node.js 18+, Express 4, SQLite (`sql.js`), JWT (`jsonwebtoken`), `bcryptjs`, `multer`, `cors`, `dotenv` |
| **Frontend** | Vanilla JS (SPA), HTML5, CSS3, Tailwind CSS (CDN), Inter font |
| **UI & Exports** | Chart.js, Lucide Icons, jsPDF + AutoTable, SheetJS (`xlsx`) |

## Project Structure
```text
GharTile-webapp/
├── .env.example              # Sample environment variables
├── .gitignore                # Excludes node_modules, .env, data/, and uploaded images
├── package.json              # Scripts & dependencies
├── public/
│   ├── index.html            # SPA shell, login view, modals & command palette
│   ├── app.js                # Frontend state, routing, charts, exports & API client
│   ├── styles.css            # Custom theme, animations & scrollbar styles
│   ├── logo.svg              # App logo & favicon
│   └── uploads/              # Product image uploads (gitignored)
└── server/
    ├── index.js              # Express app, security headers, API mounts & SPA fallback
    ├── db.js                 # sql.js schema, seeding, persistence & GST total calculator
    ├── middleware/
    │   └── auth.js           # JWT verification & permission middleware
    └── routes/
        ├── auth.js           # /api/auth (login, me)
        ├── categories.js     # /api/categories
        ├── customers.js      # /api/customers
        ├── products.js       # /api/products & image upload
        ├── quotations.js     # /api/quotations
        ├── reports.js        # /api/reports/summary
        ├── settings.js       # /api/settings
        └── staff.js          # /api/staff
```

## Quick Start (Local)
1. Install **Node.js 18+** from https://nodejs.org
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` (optional; defaults work for local testing):
   ```bash
   cp .env.example .env
   ```
   *(On Windows PowerShell: `Copy-Item .env.example .env`)*
4. Start the server:
   ```bash
   npm start
   ```
   *(Or use `npm run dev` to auto-restart on file changes via `node --watch`.)*
5. Open `http://localhost:3000` in your browser.

## Environment Variables
| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP port for the Express server |
| `JWT_SECRET` | Dev fallback | Secret key used to sign JWT session tokens (always override in production) |
| `DB_PATH` | `./data/ghartile.db` | Path to the persisted SQLite database file |

## API Overview
All routes under `/api/*` (except `/api/health` and `/api/auth/login`) require `Authorization: Bearer <token>`.

| Endpoint | Methods | Description |
| :--- | :--- | :--- |
| `/api/health` | `GET` | Health check (`{ status: "ok", time }`) |
| `/api/auth/login` | `POST` | Authenticate staff account and receive JWT |
| `/api/auth/me` | `GET` | Return current authenticated user profile |
| `/api/categories` | `GET`, `POST`, `PUT /:id`, `DELETE /:id` | Manage product categories (`editProducts` for writes) |
| `/api/products` | `GET`, `POST`, `PUT /:id`, `DELETE /:id` | Manage product catalogue (`editProducts` for writes) |
| `/api/products/upload` | `POST` | Upload product image (JPG/PNG/WebP, max 5 MB) |
| `/api/customers` | `GET`, `POST`, `PUT /:id`, `DELETE /:id` | Manage customers (`deleteQuotes` for delete) |
| `/api/quotations` | `GET`, `POST`, `PUT /:id`, `DELETE /:id` | Create/update quotations with server-side totals, price & discount checks |
| `/api/reports/summary` | `GET` | Status-filtered revenue, GST, category & top-product metrics (`viewReports`) |
| `/api/staff` | `GET`, `POST`, `PUT /:id` | Manage staff accounts, roles & discount caps (`manageStaff` for writes) |
| `/api/settings` | `GET`, `PUT` | Read/update company & quotation settings (`editSettings` for writes) |

## Default Seeded Accounts
Seeded automatically on first run when the database is empty:

| Role | Email | Password | Max Discount |
| :--- | :--- | :--- | :--- |
| **Admin** | `amit@ghartile.in` | `admin123` | 100% |
| **Sales Manager** | `neha@ghartile.in` | `manager123` | 20% |
| **Sales Staff** | `rohan@ghartile.in` | `staff123` | 8% |

> Change these seeded passwords and set a strong `JWT_SECRET` in `.env` before deploying to production.

## Production Checklist
- Set a strong random `JWT_SECRET` in `.env` and serve behind HTTPS (reverse proxy or managed host).
- Change all default staff passwords in **Staff & Access** immediately after first login.
- Back up `data/ghartile.db` and `public/uploads/` regularly (both are excluded from Git via `.gitignore`).
- To auto-attach PDFs directly inside WhatsApp messages, integrate the WhatsApp Business Cloud API on top of `POST /api/quotations`.
