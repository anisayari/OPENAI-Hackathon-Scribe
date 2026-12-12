'use client';

import type { ComponentProps } from 'react';
import VoiceAgent from './VoiceAgent';

export default function VoiceControl(props: ComponentProps<typeof VoiceAgent> & { scriptId: string }) {
  return (
    <div className="flex items-center justify-between p-4 bg-gray-100 rounded-lg">
      <VoiceAgent {...props} />
      <h3 className="text-lg font-semibold">Voice Control</h3>
      <button type="button" aria-pressed={props.isListening}
        onClick={() => props.setIsListening(!props.isListening)}
        className="rounded-lg bg-blue-600 px-6 py-3 text-white hover:bg-blue-700">
        {props.isListening ? 'Stop Listening' : 'Start Listening'}
      </button>
    </div>
  );
}
