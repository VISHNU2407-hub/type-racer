const commonWords = [
  "the", "be", "to", "of", "and", "a", "in", "that", "have", "i",
  "it", "for", "not", "on", "with", "he", "as", "you", "do", "at",
  "this", "but", "his", "by", "from", "they", "we", "say", "her", "she",
  "or", "an", "will", "my", "one", "all", "would", "there", "their", "what",
  "so", "up", "out", "if", "about", "who", "get", "which", "go", "me",
  "when", "make", "can", "like", "time", "no", "just", "him", "know", "take",
  "people", "into", "year", "your", "good", "some", "could", "them", "see", "other"
];

const techWords = [
  "algorithm", "variable", "function", "iterator", "asynchronous", "callback",
  "promise", "declaration", "implementation", "architecture", "framework",
  "compiler", "interpreter", "deployment", "repository", "container",
  "microservice", "monolith", "frontend", "backend", "fullstack",
  "database", "endpoint", "serialization", "deserialization", "authentication",
  "authorization", "middleware", "router", "websocket", "typescript", "component"
];

const randomQuotes = [
  "The only way to do great work is to love what you do.",
  "Stay hungry, stay foolish.",
  "In the middle of every difficulty lies opportunity.",
  "Life is what happens when you are busy making other plans.",
  "The future belongs to those who believe in the beauty of their dreams.",
  "The only limit to our realization of tomorrow will be our doubts of today.",
  "Ask yourself if what you did today brought you closer to where you want to be tomorrow.",
  "We become what we repeatedly do.",
  "Simplicity is the soul of efficiency."
];

const codeSnippets = [
  "const sum = (arr) => arr.reduce((a, b) => a + b, 0);",
  "function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }",
  "const res = await fetch('/api/rooms'); const data = await res.json();",
  "for (let i = 0; i < items.length; i++) { console.log(items[i]); }",
  "def binary_search(nums, target): lo, hi = 0, len(nums) - 1",
  "export type User = { id: string; name: string; active: boolean };",
  "const unique = [...new Set(values)].filter(Boolean).sort();"
];

function getRandomItem<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function generateLocalText(settings: {
  mode: 'word' | 'time';
  wordCount: number;
  difficulty: string;
  category: string;
  weakKeys?: string[];
}): string {
  const targetWordCount = settings.mode === 'time' ? 100 : settings.wordCount || 25;

  if (settings.category === 'weak' && settings.weakKeys && settings.weakKeys.length > 0) {
    const allPool = [...commonWords, ...techWords];
    const matching = allPool.filter((w) =>
      settings.weakKeys!.some((k) => w.toLowerCase().includes(k))
    );
    const pool = matching.length >= 5 ? matching : allPool;
    return Array.from({ length: targetWordCount }, () => getRandomItem(pool)).join(' ');
  }

  if (settings.category === 'code') {
    const count =
      settings.difficulty === 'easy' ? 1 : settings.difficulty === 'medium' ? 2 : 3;
    return Array.from({ length: count }, () => getRandomItem(codeSnippets)).join(' ');
  }

  if (settings.category === 'quotes') {
    const selectedQuotes: string[] = [];
    let currentWords = 0;
    const maxQuotes =
      settings.difficulty === 'easy' ? 2 : settings.difficulty === 'medium' ? 3 : 5;
    while (selectedQuotes.length < maxQuotes && currentWords < targetWordCount) {
      const quote = getRandomItem(randomQuotes);
      selectedQuotes.push(quote);
      currentWords += quote.split(/\s+/).length;
    }
    return selectedQuotes.join(' ');
  }

  const wordPool = settings.category === 'tech' ? techWords : commonWords;
  const generated: string[] = [];

  for (let i = 0; i < targetWordCount; i++) {
    let word = getRandomItem(wordPool);
    if (settings.difficulty === 'medium' && (i === 0 || Math.random() < 0.12)) {
      word = word.charAt(0).toUpperCase() + word.slice(1);
    } else if (settings.difficulty === 'hard') {
      if (i === 0 || Math.random() < 0.18) {
        word = word.charAt(0).toUpperCase() + word.slice(1);
      }
      if (i > 0 && i % 9 === 0) word += ',';
      else if (i > 0 && i % 15 === 0) word += '.';
    }
    generated.push(word);
  }

  return generated.join(' ');
}
