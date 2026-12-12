import { isProject } from '../project-stream';
import { YouTubeMCPClient } from './mcp-youtube-http';
export { YouTubeMCPClient };

interface Video {
  id?: string;
  videoId?: string;
  title?: string;
  description?: string;
  transcript?: string;
  thumbnailUrl?: string;
  channelTitle?: string;
  publishedAt?: string;
  statistics?: { viewCount?: string; likeCount?: string };
  snippet?: {
    title?: string; channelTitle?: string; description?: string; publishedAt?: string;
    thumbnails?: { high?: { url?: string } };
  };
}

let connected: Promise<YouTubeMCPClient> | undefined;
function getMCPClient() {
  const client = new YouTubeMCPClient();
  return connected ??= client.initialize().then(() => client).catch(error => {
    connected = undefined;
    throw error;
  });
}

export async function searchYouTubeVideos(query: string, maxResults = 5): Promise<Video[]> {
  const client = await getMCPClient();
  let result = await client.callTool('search_youtube_videos', { query, maxResults });
  if (isProject(result) && Array.isArray(result.content) && typeof result.content[0]?.text === 'string') {
    result = JSON.parse(result.content[0].text);
  }
  const videos = isProject(result) ? result.videos || result.items : result;
  if (!Array.isArray(videos)) return [];
  return videos.filter(isProject).slice(0, maxResults);
}

export async function analyzeVideoLandscape(query: string) {
  const client = await getMCPClient();
  return client.callTool('analyze_video_landscape', { query, maxVideos: 10 });
}
