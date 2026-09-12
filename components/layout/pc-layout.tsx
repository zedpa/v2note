"use client";

import { useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { MenuBar } from "./menu-bar";
import { useAuth } from "@/features/auth/hooks/use-auth";
import { LoginPage } from "@/features/auth/components/login-page";
import { GlobalSearch } from "@/features/search/components/global-search";
import { ActionPanel } from "@/features/action-panel/components/action-panel";
import { ReviewOverlay } from "@/features/reviews/components/review-overlay";
import { SettingsEditor } from "@/features/settings/components/settings-editor";

/** 顶栏可打开的面板（互斥单面板，同一时刻仅一个） */
type Panel = "search" | "action" | "review" | "settings" | null;

type Scene = "write" | "timeline" | "map" | "goals";

const SCENE_PATH: Record<Scene, string> = {
  write: "/write",
  timeline: "/timeline",
  map: "/map",
  goals: "/goals",
};

const PATH_SCENE: Record<string, Scene> = {
  "/write": "write",
  "/timeline": "timeline",
  "/map": "map",
  "/goals": "goals",
};

export function PCLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { loggedIn, loading, login, error: authError } = useAuth();

  const currentScene: Scene = PATH_SCENE[pathname] ?? "write";

  // 互斥单面板：同一时刻仅打开一个面板
  const [activePanel, setActivePanel] = useState<Panel>(null);
  const closePanel = () => setActivePanel(null);

  const handleSceneChange = (scene: Scene) => {
    router.push(SCENE_PATH[scene]);
  };

  const handleAction = (action: string) => {
    switch (action) {
      case "搜索":
        setActivePanel("search");
        break;
      case "行动":
        setActivePanel("action");
        break;
      case "回顾":
        setActivePanel("review");
        break;
      case "设置":
        setActivePanel("settings");
        break;
      case "语音":
        // PC 端暂无专属录音入口，跳转写作页的录音入口
        closePanel();
        router.push("/write");
        break;
      default:
        break;
    }
  };

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-cream">
        <p className="text-sm text-bark/50">加载中...</p>
      </div>
    );
  }

  if (!loggedIn) {
    return <LoginPage onLogin={login} onLoginWithEmail={() => Promise.resolve()} onSwitchToRegister={() => {}} onForgotPassword={() => {}} error={authError} />;
  }

  return (
    <>
      <MenuBar
        currentScene={currentScene}
        onSceneChange={handleSceneChange}
        onAction={handleAction}
      />
      {children}

      {/* 顶栏 action 对应的面板（互斥，同一时刻仅一个打开） */}
      {/* GlobalSearch isOpen=false 时不发请求，可始终挂载；ActionPanel 挂载即拉取数据，
          故与 Review/Settings 一样条件渲染，避免未打开时产生无谓请求 */}
      <GlobalSearch isOpen={activePanel === "search"} onClose={closePanel} />
      {activePanel === "action" && <ActionPanel isOpen onClose={closePanel} />}
      {activePanel === "review" && <ReviewOverlay onClose={closePanel} />}
      {activePanel === "settings" && <SettingsEditor onClose={closePanel} />}
    </>
  );
}
