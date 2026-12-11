/** 语言 / 主题偏好：本地持久化，不碰后端。 */
import { useCallback, useEffect, useState } from 'react'

export type Lang = 'zh' | 'en'
export type Theme = 'dark' | 'light'

const LANG_KEY = 'canvasx.lang'
const THEME_KEY = 'canvasx.theme'

export const dict = {
  zh: {
    appName: 'CanvasX',
    tagline: '本地电商出图工作台',
    nav_batch: '批量任务台',
    nav_canvas: '全部画布',
    nav_create: '创建项目组',
    group_space: '创作空间',
    group_project: '项目组',
    group_assets: '资产空间',
    group_workspace: '工作区管理',
    group_ext: '扩展工具',
    nav_assets_mine: '我的资产库',
    nav_assets_online: '在线资产库',
    nav_ws_canvas: '管理画布',
    nav_vip: 'VIP 与积分',
    nav_plugins: '插件与开发',
    settings: '设置',
    api_settings: 'API 设置',
    more_settings: '更多设置',
    account: '账号',
    theme: '主题',
    dark: '暗黑',
    light: '明亮',
    language: '语言',
    workflow: '工作流设置',
    project_home: '项目主页',
    tutorial: '教程 & 说明',
    login: '登录',
    logout: '退出登录',
    signup: '注册',
    login_hint: '在浏览器完成授权后会自动回到这里',
    profile: '昵称',
    avatar: '头像地址',
    save: '保存',
    base_url: '请求地址',
    api_key: 'API Key',
    unlock: '解锁',
    unlock_tip: '修改 API 地址需要验证码',
    verify_code: '请输入验证码',
    cancel: '取消',
    confirm: '确定',
    pull_models: '拉取模型',
    image_model: '生图模型',
    chat_model: '聊天模型',
    video_model: '视频模型',
    no_model: '暂无模型',
    need_key: '请先在「API 设置」里填写你的 API Key，才能拉取模型并使用画布。',
    ready: '本地环境就绪',
    preparing: '正在准备本地环境…',
    not_ready: '本地环境准备失败',
  },
  en: {
    appName: 'CanvasX',
    tagline: 'Local studio for e-commerce visuals',
    nav_batch: 'Batch Jobs',
    nav_canvas: 'All Canvases',
    nav_create: 'New Project Group',
    group_space: 'Workspace',
    group_project: 'Projects',
    group_assets: 'Assets',
    group_workspace: 'Management',
    group_ext: 'Extensions',
    nav_assets_mine: 'My Library',
    nav_assets_online: 'Online Library',
    nav_ws_canvas: 'Manage Canvases',
    nav_vip: 'VIP & Credits',
    nav_plugins: 'Plugins & Dev',
    settings: 'Settings',
    api_settings: 'API Settings',
    more_settings: 'More Settings',
    account: 'Account',
    theme: 'Theme',
    dark: 'Dark',
    light: 'Light',
    language: 'Language',
    workflow: 'Workflow',
    project_home: 'Project Home',
    tutorial: 'Docs & Tutorial',
    login: 'Sign in',
    logout: 'Sign out',
    signup: 'Sign up',
    login_hint: 'Finish authorization in your browser; this page will update itself.',
    profile: 'Display name',
    avatar: 'Avatar URL',
    save: 'Save',
    base_url: 'Endpoint',
    api_key: 'API Key',
    unlock: 'Unlock',
    unlock_tip: 'Changing the endpoint requires a verification code',
    verify_code: 'Verification code',
    cancel: 'Cancel',
    confirm: 'OK',
    pull_models: 'Pull models',
    image_model: 'Image model',
    chat_model: 'Chat model',
    video_model: 'Video model',
    no_model: 'No models yet',
    need_key: 'Add your API key in API Settings before pulling models or using the canvas.',
    ready: 'Local engine ready',
    preparing: 'Starting local engine…',
    not_ready: 'Local engine failed to start',
  },
} as const

export type Dict = typeof dict.zh

export function usePrefs() {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem(LANG_KEY) as Lang) || 'zh')
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem(THEME_KEY) as Theme) || 'dark')

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem(THEME_KEY, theme)
  }, [theme])

  useEffect(() => {
    localStorage.setItem(LANG_KEY, lang)
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
  }, [lang])

  const t = useCallback((k: keyof Dict) => dict[lang][k] ?? String(k), [lang])
  return { lang, setLang, theme, setTheme, t }
}
