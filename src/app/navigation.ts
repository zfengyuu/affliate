import {
  ArrowLeftRight,
  ChartNoAxesColumnIncreasing,
  Cable,
  History,
  House,
  ListChecks,
  MessageSquareText,
  Radio,
  Route,
  Settings2,
  Sparkles,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

export type AppPage = {
  path: `/${string}`;
  label: string;
  title: string;
  description: string;
  icon: LucideIcon;
};

export const appPages = [
  {
    path: "/onboarding",
    label: "Thiết lập",
    title: "Thiết lập ban đầu",
    description: "Chuẩn bị cấu hình cục bộ trước khi kết nối dịch vụ.",
    icon: Sparkles,
  },
  {
    path: "/dashboard",
    label: "Tổng quan",
    title: "Tổng quan",
    description: "Theo dõi hoạt động cục bộ và các trạng thái cần chú ý.",
    icon: House,
  },
  {
    path: "/connections",
    label: "Kết nối",
    title: "Kết nối",
    description: "Quản lý các kết nối thử nghiệm và trạng thái phiên.",
    icon: Cable,
  },
  {
    path: "/groups",
    label: "Nhóm",
    title: "Nhóm và quyền",
    description: "Xem nhóm và quyền được cấp rõ ràng.",
    icon: UsersRound,
  },
  {
    path: "/converter",
    label: "Chuyển đổi liên kết",
    title: "Chuyển đổi liên kết",
    description: "Chuẩn bị liên kết Shopee để kiểm tra trước khi sử dụng.",
    icon: ArrowLeftRight,
  },
  {
    path: "/routes",
    label: "Quy tắc",
    title: "Quy tắc chuyển tiếp",
    description: "Tổ chức nguồn, đích và bước duyệt cho từng quy tắc.",
    icon: Route,
  },
  {
    path: "/queue",
    label: "Hàng đợi",
    title: "Hàng đợi duyệt",
    description: "Xem nội dung chờ được kiểm tra trước khi gửi.",
    icon: ListChecks,
  },
  {
    path: "/history",
    label: "Lịch sử",
    title: "Lịch sử hoạt động",
    description: "Tra cứu sự kiện và kết quả đã được ghi nhận.",
    icon: History,
  },
  {
    path: "/analytics",
    label: "Báo cáo",
    title: "Báo cáo",
    description: "Đối soát kết quả gửi cục bộ và số liệu từ báo cáo Shopee.",
    icon: ChartNoAxesColumnIncreasing,
  },
  {
    path: "/settings",
    label: "Cài đặt",
    title: "Cài đặt",
    description: "Tuỳ chỉnh giao diện và các lựa chọn cục bộ.",
    icon: Settings2,
  },
  {
    path: "/message-converter",
    label: "Chuyển đổi tin nhắn",
    title: "Chuyển đổi tin nhắn",
    description: "Chuẩn bị bản nháp và giữ nguyên nội dung do bạn viết.",
    icon: MessageSquareText,
  },
  {
    path: "/broadcast",
    label: "Gửi theo nhóm",
    title: "Gửi theo nhóm",
    description: "Chuẩn bị tin nhắn cho các nhóm đã được cho phép.",
    icon: Radio,
  },
] satisfies AppPage[];

export type DeclaredAppPage = (typeof appPages)[number];

export const navigationGroups = [
  { label: "Khởi động", paths: ["/onboarding"] },
  { label: "Không gian", paths: ["/dashboard"] },
  {
    label: "Vận hành",
    paths: [
      "/connections",
      "/groups",
      "/routes",
      "/queue",
      "/history",
      "/analytics",
    ],
  },
  {
    label: "Công cụ",
    paths: ["/converter", "/message-converter", "/broadcast"],
  },
  { label: "Tuỳ chỉnh", paths: ["/settings"] },
] as const;

export function getPage(pathname: string) {
  return appPages.find((page) => page.path === pathname);
}
