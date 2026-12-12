'use client';

import { useEffect, useState } from 'react';

export default function CheckConnection() {
  const [message, setMessage] = useState('Checking the workspace connection…');
  useEffect(() => {
    fetch('/api/test-firebase', { cache: 'no-store' }).then(response => {
      setMessage(response.ok ? 'Workspace connected.' : 'Connection unavailable.');
    }).catch(() => setMessage('Connection failed.'));
  }, []);
  return <main className="p-8"><h1>Firestore read check</h1><p role="status">{message}</p></main>;
}
