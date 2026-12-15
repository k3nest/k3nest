/**
 * Do something with each, only a few at a time. What fails is the business of whoever does it
 */
export async function few<T>(most: number, all: readonly T[], act: (one: T, index: number) => Promise<void>): Promise<void> {
    let next: number = 0
    const turn = async (): Promise<void> => {
        while (next < all.length) {
            const i: number = next++
            await act(all[i], i)
        }
    }
    await Promise.all(Array.from({length: Math.min(most, all.length)}, turn))
}
