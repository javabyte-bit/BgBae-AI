# 🎨 BgBae AI

### Remove backgrounds. Create possibilities.

**BgBae AI** is an AI-powered background removal platform designed to make image editing effortless. Upload an image, remove its background, customize the result, and download your creation — all through a clean and intuitive interface.

<p align="center">
  <strong>✨ One Upload. One Click. A Whole New Look.</strong>
</p>

---

## 🌐 Live Project

🚀 **Live Website:** [BgBae AI](https://your-deployed-frontend-url.com)

💻 **Source Code:** [GitHub Repository](https://github.com/your-username/BgBae-AI)

---

## ✨ Features

- 🪄 **AI Background Removal** – Automatically remove image backgrounds.
- 🖼️ **Image Upload** – Simple and convenient image uploading experience.
- 🎨 **Custom Backgrounds** – Replace transparent backgrounds with custom colours.
- ⚡ **Live Image Editing** – Adjust image appearance and positioning with real-time previews.
- 📐 **Subject Adjustments** – Customize size, position and rotation.
- 🌈 **Image Enhancements** – Fine-tune brightness, contrast, warmth and shadows.
- 🔐 **Secure Authentication** – Register and log in using email and password.
- 🔗 **Social Authentication** – Google and GitHub sign-in support.
- 💳 **Credit System** – Daily image allowances and usage tracking.
- 📥 **Image Downloads** – Download your edited creations.
- 📱 **Responsive Interface** – Designed for a smooth experience across screen sizes.

---

## 🛠️ Tech Stack

| Layer | Technologies |
|---|---|
| Frontend | React, Vite, TypeScript |
| Styling | Tailwind CSS |
| Backend | Node.js, Express.js, TypeScript |
| Database | MongoDB Atlas, Mongoose |
| Authentication | JWT, HTTP-only Cookies, OAuth |
| Image Processing | Sharp |
| AI Processing | Background Removal Providers |
| Deployment | Vercel, Render |

---

## 🏗️ Architecture

BgBae AI follows a client-server architecture.

```text
                 ┌─────────────────────┐
                 │      BgBae AI       │
                 │    React + Vite     │
                 └──────────┬──────────┘
                            │
                            ▼
                 ┌─────────────────────┐
                 │    Express API      │
                 │   Node.js + TS      │
                 └──────────┬──────────┘
                            │
             ┌──────────────┼──────────────┐
             │              │              │
             ▼              ▼              ▼
       ┌───────────┐  ┌───────────┐  ┌───────────┐
       │ MongoDB   │  │ AI Image  │  │  Sharp    │
       │  Atlas    │  │ Processing│  │ Processing│
       └───────────┘  └───────────┘  └───────────┘
```

---

## 🔐 Authentication

BgBae AI supports:

- Email and password authentication.
- Google OAuth authentication.
- GitHub OAuth authentication.
- JWT-based session authentication.
- HTTP-only session cookies.

Social authentication uses the same Express API and MongoDB user system as traditional authentication.

Existing accounts are not automatically linked through email matching. Users must explicitly connect their social accounts.

---

## 🎟️ Free Image Credits

BgBae AI uses a daily usage allowance to manage image processing.

| User Type | Daily Allowance |
|---|---:|
| Registered users | 3 image operations |
| Guest users | 2 image attempts |

- Allowances reset at midnight UTC.
- Unused daily allowances do not carry over.
- Existing account balances and transaction history are preserved.

---

## 🚀 Run Locally

### Prerequisites

- Node.js 20+
- npm
- MongoDB Atlas account
- Git

### 1. Clone the repository

```bash
git clone <your-repository-url>
cd BgBae-AI
```

### 2. Install dependencies

```bash
npm install
```

Install backend dependencies:

```bash
cd server
npm install
```

### 3. Configure environment variables

Create your frontend and backend environment files using the provided examples.

Configure the required variables, including:

**Backend (`server/.env`)**

```env
PORT=4000
MONGODB_URI=your_mongodb_connection_string
JWT_ACCESS_SECRET=your_secret
APP_URL=http://localhost:8080
API_PUBLIC_URL=http://localhost:4000
```

Configure additional credentials for AI processing, OAuth providers and other integrations as required by your environment.

Never commit `.env` files or expose API secrets.

### 4. Start the application

Start the backend:

```bash
cd server
npm run dev
```

Start the frontend from the project root:

```bash
npm run dev
```

Open the local URL displayed by Vite in your browser.

---

## 🔑 Google & GitHub OAuth Setup

To enable social authentication:

1. Create a Google OAuth client in Google Cloud Console.
2. Create a GitHub OAuth App.
3. Configure the callback URLs.

**Google callback:**

```text
http://localhost:4000/api/auth/google/callback
```

**GitHub callback:**

```text
http://localhost:4000/api/auth/github/callback
```

Add the following credentials to `server/.env`:

```env
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
```

For production, configure the corresponding HTTPS callback URLs using your deployed API URL.

---

## ☁️ Deployment

The application uses a split deployment architecture:

| Component | Hosting |
|---|---|
| Frontend | Vercel |
| Backend API | Render |
| Database | MongoDB Atlas |

Ensure production environment variables and OAuth callback URLs are configured correctly before deployment.

---

## 🔒 Security

Security considerations implemented in the application include:

- HTTP-only authentication cookies.
- Server-side authentication and authorization.
- Protected API endpoints.
- Environment-based secret management.
- Credit validation for image operations.
- Explicit social account linking.

---

## 🎯 Project Goals

BgBae AI aims to make professional-looking image editing more accessible by combining AI-powered background removal with practical customization tools.

The project explores full-stack development, API integration, authentication, database management, image processing and cloud deployment.

---

## 👩‍💻 Built With

Created as a full-stack development project using modern web technologies, AI-powered image processing and cloud infrastructure.

**Made with 💗 and a little AI magic.**

---

<p align="center">
  <strong>BgBae AI — Make Every Background Count.</strong>
</p>

<p align="center">
  ⭐ If you find this project interesting, consider giving it a star!
</p>
