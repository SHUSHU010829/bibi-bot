export const xpForLevel = (level: number): number =>
  5 * level * level + 50 * level + 100;

export interface LevelProgress {
  level: number;
  currentLevelXp: number;
  xpToNextLevel: number;
  progress: number;
}

export const getLevelProgress = (totalXp: number): LevelProgress => {
  let level = 0;
  let xpAccum = 0;
  while (xpAccum + xpForLevel(level) <= totalXp) {
    xpAccum += xpForLevel(level);
    level += 1;
    if (level > 999) break;
  }
  const currentLevelXp = totalXp - xpAccum;
  const xpToNextLevel = xpForLevel(level);
  return {
    level,
    currentLevelXp,
    xpToNextLevel,
    progress: Math.min(1, currentLevelXp / xpToNextLevel),
  };
};

export const randomInt = (min: number, max: number): number =>
  Math.floor(Math.random() * (max - min + 1)) + min;
