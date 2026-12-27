const apiOrigin = process.env.RXDESK_API_URL || 'http://127.0.0.1:3000';

const nextConfig = {
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${apiOrigin}/api/:path*`
      },
      {
        source: '/health',
        destination: `${apiOrigin}/health`
      }
    ];
  }
};

export default nextConfig;
