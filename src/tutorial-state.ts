/** Saved progress through the first-course tutorial. Pure data, so the game and saves can use it without the interface. */
export const TUTORIAL_VERSION = 4;
export interface TutorialState {
  step: number;
  done: boolean;
  /** 4 = design a par 3, a par 4 and a par 5, then place the clubhouse; 3 = play the opening par 4; 2 = the build-first tutorial. Missing = a save from before it existed (or the old practice course). */
  v?: number;
  /** Replaying from the menu on an existing course: the three design lessons only, and nothing is built or charged. */
  replay?: boolean;
}
export const freshTutorial = (): TutorialState => ({ step: 0, done: false, v: TUTORIAL_VERSION });

export interface TestRound { name: string; type: 'beginner' | 'regular' | 'skilled'; strokes: number; par: number; shots: number; rough: number; bunker: number; water: number; }
const parWord = (over: number) => (over === 0 ? 'par' : over === -1 ? 'a birdie' : over < -1 ? `${-over} under par` : over === 1 ? 'a bogey' : `${over} over par`);
/** The result line the tutorial shows for a test golfer, from what that golfer actually did. */
export function testResultLine(r: TestRound): string {
  return `${r.name}, a ${r.type} golfer, took ${r.strokes} on this par ${r.par}${r.strokes === r.par ? '' : ` (${parWord(r.strokes - r.par)})`}.`;
}
/** One brief, useful thing to take from that round. Always drawn from the round itself. */
export function testObservation(r: TestRound): string {
  const over = r.strokes - r.par;
  if (r.water > 0) return 'They found water. Leave a safe route around it.';
  if (r.bunker > 0 && over > 0) return 'Sand cost them strokes. A bunker or two is plenty.';
  if (over >= 2) return r.type === 'skilled' ? 'Even a skilled golfer struggled. Check for trees or hazards on the line.' : 'A tough hole for them. Wider fairway gives golfers room to miss.';
  if (r.rough >= 2) return 'They spent time in the rough. More fairway where drives land keeps play moving.';
  if (over < 0) return 'Easy and friendly. A bunker by the green would add a little challenge.';
  if (over === 0 && r.bunker === 0) return 'A comfortable par with no hazards in play. A bunker beside the green would add interest.';
  return 'A fair test. Golfers enjoy a mix of easy and tricky holes.';
}
