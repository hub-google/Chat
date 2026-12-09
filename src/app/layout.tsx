import type { Metadata } from 'next';
import './globals.css';
import { VersionPoller } from '../components/VersionPoller';
import { OutboxRecovery } from '../components/OutboxRecovery';

export const metadata: Metadata = {
  title: '聊天怪獸｜匿名聊天室',
  description: '聊天怪獸提供網頁匿名聊天與即時配對，讓你自在開啟對話。',
  manifest: `${process.env.NEXT_PUBLIC_BASE_PATH || ''}/manifest.json`,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-TW">
      <body>
        <VersionPoller />
        <OutboxRecovery />
        {children}
      </body>
    </html>
  );
}
