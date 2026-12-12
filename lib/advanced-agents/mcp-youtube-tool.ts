import { z } from 'zod';
import { tool, Tool } from '@openai/agents';
import { createYouTubeCaptionsClient } from '../mcp/youtube-captions-client';

export function youtubeTool(): Tool {
  const client = createYouTubeCaptionsClient();
  
  return tool({
    name: 'youtube_search',
    description: 'Search YouTube videos and get transcripts for research.',
    parameters: z.object({ query: z.string().min(1), maxResults: z.number().int().min(1).max(10).nullable() }),
    execute: async args => {
      try {
        
        // Search for videos
        const videos = await client.searchVideos(args.query, args.maxResults || 3);
        
        if (videos.length === 0) {
          return {
            success: false,
            message: 'No YouTube videos found for this query'
          };
        }
        
        // Get transcripts for found videos
        const results = [];
        for (const video of videos) {
          try {
            const captionsData = await client.getVideoWithCaptions(video.id);
            results.push({
              title: video.title,
              url: `https://youtube.com/watch?v=${video.id}`,
              channel: video.channelTitle,
              publishedAt: video.publishedAt,
              transcript: captionsData.fullTranscript.substring(0, 2000) + '...' // Limit transcript length
            });
          } catch {
          }
        }
        
        return {
          success: true,
          videos: results
        };
      } catch {
        return {
          success: false,
          error: 'Video search unavailable.'
        };
      }
    }
  });
}
