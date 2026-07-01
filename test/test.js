'use strict';

var assert = require('assert');
const ocr = require('../src/index');
const sharp = require('sharp')
const loadImage = async function() {
  let image = await sharp('./test/ocr-test.jpg')
  let data = await image.toBuffer();
  return data;
}
describe('@ocr - Check If Works', function() {
  it('Should detect text with default settings', async function() {
  	this.timeout(120000);
    let image = await loadImage();
    let text = await ocr(image);
    assert.equal(text.confidence, 86)
    return;
  })
  it('Should detect text with english language', async function() {
  	this.timeout(120000);
    let image = await loadImage();
    let text = await ocr(image, {lang: 'eng'});
    assert.equal(text.confidence, 86)
    return;
  })
})