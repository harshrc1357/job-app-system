/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: 'http://127.0.0.1:8000/api/:path*',
      },
      {
        source: '/resumes-files/:path*',
        destination: 'http://127.0.0.1:8000/resumes-files/:path*',
      },
    ];
  },
  // If we want to serve statically from FastAPI later, we could use output: 'export', 
  // but rewrites don't work with export. So we keep it default for dev.
};

export default nextConfig;
