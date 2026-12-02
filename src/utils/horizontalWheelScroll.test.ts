import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeHorizontalWheelScroll } from './horizontalWheelScroll';

describe('horizontalWheelScroll', () => {
  it('converts vertical wheel down/up into horizontal scroll right/left when rail has overflow', () => {
    const down = computeHorizontalWheelScroll({
      deltaX: 0,
      deltaY: 120,
      scrollLeft: 50,
      scrollWidth: 1200,
      clientWidth: 600,
    });
    assert.equal(down.shouldIntercept, true);
    assert.equal(down.nextScrollLeft, 170);

    const up = computeHorizontalWheelScroll({
      deltaX: 0,
      deltaY: -80,
      scrollLeft: 170,
      scrollWidth: 1200,
      clientWidth: 600,
    });
    assert.equal(up.shouldIntercept, true);
    assert.equal(up.nextScrollLeft, 90);
  });

  it('releases wheel event to page scroll when rail reaches left or right boundary', () => {
    const atStartUp = computeHorizontalWheelScroll({
      deltaX: 0,
      deltaY: -100,
      scrollLeft: 0,
      scrollWidth: 1200,
      clientWidth: 600,
    });
    assert.equal(atStartUp.shouldIntercept, false);

    const atEndDown = computeHorizontalWheelScroll({
      deltaX: 0,
      deltaY: 100,
      scrollLeft: 600,
      scrollWidth: 1200,
      clientWidth: 600,
    });
    assert.equal(atEndDown.shouldIntercept, false);
  });

  it('does not intercept native horizontal trackpad gestures or non-overflowing rails', () => {
    const trackpadHorizontal = computeHorizontalWheelScroll({
      deltaX: 90,
      deltaY: 10,
      scrollLeft: 100,
      scrollWidth: 1200,
      clientWidth: 600,
    });
    assert.equal(trackpadHorizontal.shouldIntercept, false);

    const noOverflow = computeHorizontalWheelScroll({
      deltaX: 0,
      deltaY: 100,
      scrollLeft: 0,
      scrollWidth: 600,
      clientWidth: 600,
    });
    assert.equal(noOverflow.shouldIntercept, false);
  });
});
