import { HomePageContent, homePageMetadata } from "@/components/marketing/pages/home-page";

/** 中文首页的元数据（英文版：app/(site)/page.tsx）。 */
export const generateMetadata = homePageMetadata("zh-CN");

/** The public landing page in Chinese (/zh). */
export default function HomePageZh() {
  return <HomePageContent locale="zh-CN" />;
}
