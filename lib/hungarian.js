// pure Kuhn-Munkres (Hungarian) algorithm for minimum-cost bipartite assignment.
// solves an m x n cost matrix in O(k^3) where k = max(m, n), zero dependencies.

const INF = 1e15

/**
 * Compute minimum-cost assignment for a rectangular cost matrix.
 * @param {number[][]} costMatrix - m rows x n cols of finite numeric costs
 * @returns {Array<[number, number]>} Array of [rowIdx, colIdx] pairs for original rows/cols
 */
export function solveAssignment(costMatrix) {
    const numRows = costMatrix.length
    if (numRows === 0) return []
    const numCols = costMatrix[0].length
    if (numCols === 0) return []

    const n = Math.max(numRows, numCols)
    const u = new Array(n + 1).fill(0)
    const v = new Array(n + 1).fill(0)
    const p = new Array(n + 1).fill(0)
    const way = new Array(n + 1).fill(0)

    const costAt = (i, j) => (i <= numRows && j <= numCols ? costMatrix[i - 1][j - 1] : 0)

    for (let i = 1; i <= n; i++) {
        p[0] = i
        let j0 = 0
        const minv = new Array(n + 1).fill(INF)
        const used = new Array(n + 1).fill(false)

        do {
            used[j0] = true
            const i0 = p[j0]
            let delta = INF
            let j1 = 0
            for (let j = 1; j <= n; j++) {
                if (used[j]) continue
                const cur = costAt(i0, j) - u[i0] - v[j]
                if (cur < minv[j]) {
                    minv[j] = cur
                    way[j] = j0
                }
                if (minv[j] < delta) {
                    delta = minv[j]
                    j1 = j
                }
            }
            for (let j = 0; j <= n; j++) {
                if (used[j]) {
                    u[p[j]] += delta
                    v[j] -= delta
                } else {
                    minv[j] -= delta
                }
            }
            j0 = j1
        } while (p[j0] !== 0)

        do {
            const j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
        } while (j0 !== 0)
    }

    const result = []
    for (let j = 1; j <= numCols; j++) {
        if (p[j] >= 1 && p[j] <= numRows) {
            result.push([p[j] - 1, j - 1])
        }
    }
    return result
}
