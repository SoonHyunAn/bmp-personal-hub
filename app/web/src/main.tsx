import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import "./styles.css";
import { queryClient } from "./api";
import { ConfirmProvider, ToastProvider } from "./ui";
import { applyAppearance, Shell } from "./Shell";
import { HomePage } from "./pages/Home";
import { MailPage } from "./pages/Mail";
import { MailRulesPage } from "./pages/MailRules";
import { SettingsPage } from "./pages/Settings";
import { NewsPage } from "./pages/News";
import { AssistantPage } from "./pages/Assistant";
import { PcGuardPage } from "./pages/PcGuard";
import { NotificationsPage } from "./pages/Notifications";
import { registerSw } from "./push";
import { DiaryPage } from "./pages/Life";
import { PhotosPage } from "./pages/Photos";
import { WelcomePage } from "./pages/Welcome";
import { CalendarPage, MemoPage } from "./pages/Organizer";
import { ManualPage } from "./pages/Manual";
import { MailBillsPage, MailGuardPage, MailLogPage, MailTeachPage } from "./pages/MailMore";

// 서버 설정을 받기 전에 지난번 테마를 먼저 입혀 깜빡임을 막는다
try { const a = localStorage.getItem("bmp-appearance"); if (a) applyAppearance(JSON.parse(a)); } catch { /* 처음 실행 */ }

const router = createBrowserRouter([
  {
    path: "/",
    element: <Shell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "mail", element: <MailPage /> },
      { path: "mail/rules", element: <MailRulesPage /> },
      { path: "mail/teach", element: <MailTeachPage /> },
      { path: "mail/log", element: <MailLogPage /> },
      { path: "mail/bills", element: <MailBillsPage /> },
      { path: "assistant", element: <AssistantPage /> },
      { path: "pc", element: <PcGuardPage /> },
      { path: "notifications", element: <NotificationsPage /> },
      { path: "memo", element: <MemoPage /> },
      { path: "calendar", element: <CalendarPage /> },
      { path: "mail/guard", element: <MailGuardPage /> },
      { path: "diary", element: <DiaryPage /> },
      { path: "photos", element: <PhotosPage /> },
      { path: "welcome", element: <WelcomePage /> },
      { path: "assistant/:tab", element: <AssistantPage /> },
      { path: "settings", element: <SettingsPage /> },
      { path: "settings/manual", element: <ManualPage /> },
      { path: "news", element: <NewsPage /> },
    ],
  },
]);

// 첫 화면(index.html #boot)은 앱이 그려진 다음 살짝 사라지게
(window as unknown as { __bmpUp?: boolean }).__bmpUp = true;
requestAnimationFrame(() => { const b = document.getElementById("boot"); if (!b) return; b.style.transition = "opacity 180ms"; b.style.opacity = "0"; setTimeout(() => b.remove(), 200); });
registerSw();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ConfirmProvider>
          <RouterProvider router={router} />
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
