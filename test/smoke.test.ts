describe('smoke test', () => {
  it('runs the Jest 30 + ts-jest toolchain end to end', () => {
    expect([1, 2, 3].map((n) => n * 2)).toEqual([2, 4, 6]);
  });
});
