import { describe, expect, it } from 'vitest';
import { filterAdultLiveChannels, isAdultLiveChannel } from './live-adult-filter';
import { parseM3u } from './m3u-parser';

describe('isAdultLiveChannel', () => {
  it('按频道名命中成人分类标识', () => {
    expect(isAdultLiveChannel({ name: '某某成人频道' })).toBe(true);
    expect(isAdultLiveChannel({ name: 'XXX 1' })).toBe(true);
    expect(isAdultLiveChannel({ name: 'Adult Channel' })).toBe(true);
    expect(isAdultLiveChannel({ name: '18+ 频道' })).toBe(true);
  });

  it('按分组命中（分组名带成人标识但台名正常）', () => {
    expect(isAdultLiveChannel({ name: 'Channel 1', group: '成人' })).toBe(true);
    expect(isAdultLiveChannel({ name: 'Channel 2', group: 'Adult' })).toBe(true);
  });

  it('正常频道不会被误伤', () => {
    expect(isAdultLiveChannel({ name: 'CCTV-1 综合', group: '央视' })).toBe(false);
    expect(isAdultLiveChannel({ name: '社会福利频道', group: '生活' })).toBe(false);
    expect(isAdultLiveChannel({ name: 'BBC World News', group: 'News' })).toBe(false);
    expect(isAdultLiveChannel({})).toBe(false);
  });

  it('英文边界匹配不误伤地名', () => {
    expect(isAdultLiveChannel({ name: 'Sussex TV' })).toBe(false);
    expect(isAdultLiveChannel({ name: 'Essex Life' })).toBe(false);
  });
});

describe('filterAdultLiveChannels', () => {
  it('只保留非成人频道', () => {
    const list = [
      { name: 'CCTV-1 综合' },
      { name: '某某成人频道' },
      { name: '湖南卫视' },
      { name: 'XXX 1' },
    ];
    expect(filterAdultLiveChannels(list).map((c) => c.name)).toEqual(['CCTV-1 综合', '湖南卫视']);
  });

  it('解析 M3U 时直接丢弃成人频道', () => {
    const content = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-id="cctv1" group-title="央视",CCTV-1 综合',
      'https://example.com/1.m3u8',
      '#EXTINF:-1 group-title="成人",某某频道',
      'https://example.com/2.m3u8',
      '#EXTINF:-1 group-title="新闻",BBC World News',
      'https://example.com/3.m3u8',
    ].join('\n');
    expect(parseM3u(content).map((c) => c.name)).toEqual(['CCTV-1 综合', 'BBC World News']);
  });
});
