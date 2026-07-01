const fs = require('fs');
const path = require('path');
const TesseractCore = require('../lib/tesseract-core.asm');
const defaultParams = require('../config/defaultParams');
const CONSTANTS = require('../constants');
const loadedLanguages = {};

let TessModule;

TesseractCore({
  TesseractProgress(percent) {
    process.stdout.write('OCR Progress: ' + Math.round((Math.max(0, (percent - 30) / 70)) * 100) + '%  \r');
  }
}).then((tmodule) => { TessModule = tmodule; })


const loadLanguage = function(lang) {
  try {
    const buf = fs.readFileSync(path.join(__dirname, `../lang/${lang}.traineddata`));
    TessModule.FS.writeFile(`${lang}.traineddata`, buf);
  } catch (e) {
    console.error(e);
    // cant load, forget about it
  }
}
const loadLanguages = function(lang) {
  for (let l of lang.split('+')) {
    if (loadLanguages[l]) {
      continue;
    }
    loadLanguage(l)
    loadLanguage[l] = true;
  }
}

const setParameters = function(api, params) {
  Object.keys(params)
    .filter((k) => !k.startsWith('tessjs_'))
    .forEach((key) => {
      api.SetVariable(key, params[key]);
    });
  return;
};

const deindent = (html) => {
  const lines = html.split('\n');
  if (lines[0].substring(0, 2) === '  ') {
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].substring(0, 2) === '  ') {
        lines[i] = lines[i].slice(2);
      }
    }
  }
  return lines.join('\n');
};

const circularize = function(page) {
  const blocks = [];
  const paragraphs = [];
  const lines = [];
  const words = [];
  const symbols = [];

  page.blocks.forEach((block) => {
    block.paragraphs.forEach((paragraph) => {
      paragraph.lines.forEach((line) => {
        line.words.forEach((word) => {
          word.symbols.forEach((sym) => {
            symbols.push({ ...sym,
              page,
              block,
              paragraph,
              line,
              word,
            });
          });
          words.push({
            ...word,
            page,
            block,
            paragraph,
            line,
          });
        });
        lines.push({
          ...line,
          page,
          block,
          paragraph,
        });
      });
      paragraphs.push({
        ...paragraph,
        page,
        block,
      });
    });
    blocks.push({
      ...block,
      page,
    });
  });

  return {
    ...page,
    blocks,
    paragraphs,
    lines,
    words,
    symbols,
  };

}

const dump = (TessModule, api, {
  tessjs_create_hocr,
  tessjs_create_tsv,
  tessjs_create_box,
  tessjs_create_unlv,
  tessjs_create_osd,
}) => {
  const ri = api.GetIterator();
  const {
    RIL_BLOCK,
    RIL_PARA,
    RIL_TEXTLINE,
    RIL_WORD,
    RIL_SYMBOL,
  } = TessModule;
  const blocks = [];
  let block;
  let para;
  let textline;
  let word;
  let symbol;

  const enumToString = (value, prefix) => (
    Object.keys(TessModule)
    .filter((e) => (e.startsWith(`${prefix}_`) && TessModule[e] === value))
    .map((e) => e.slice(prefix.length + 1))[0]
  );

  ri.Begin();
  do {
    if (ri.IsAtBeginningOf(RIL_BLOCK)) {
      const poly = ri.BlockPolygon();
      let polygon = null;
      // BlockPolygon() returns null when automatic page segmentation is off
      if (TessModule.getPointer(poly) > 0) {
        const n = poly.get_n();
        const px = poly.get_x();
        const py = poly.get_y();
        polygon = [];
        for (let i = 0; i < n; i += 1) {
          polygon.push([px.getValue(i), py.getValue(i)]);
        }
        /*
         * TODO: find out why _ptaDestroy doesn't work
         */
        // TessModule._ptaDestroy(TessModule.getPointer(poly));
      }

      block = {
        paragraphs: [],
        text: ri.GetUTF8Text(RIL_BLOCK),
        confidence: ri.Confidence(RIL_BLOCK),
        baseline: ri.getBaseline(RIL_BLOCK),
        bbox: ri.getBoundingBox(RIL_BLOCK),
        blocktype: enumToString(ri.BlockType(), 'PT'),
        polygon,
      };
      blocks.push(block);
    }
    if (ri.IsAtBeginningOf(RIL_PARA)) {
      para = {
        lines: [],
        text: ri.GetUTF8Text(RIL_PARA),
        confidence: ri.Confidence(RIL_PARA),
        baseline: ri.getBaseline(RIL_PARA),
        bbox: ri.getBoundingBox(RIL_PARA),
        is_ltr: !!ri.ParagraphIsLtr(),
      };
      block.paragraphs.push(para);
    }
    if (ri.IsAtBeginningOf(RIL_TEXTLINE)) {
      textline = {
        words: [],
        text: ri.GetUTF8Text(RIL_TEXTLINE),
        confidence: ri.Confidence(RIL_TEXTLINE),
        baseline: ri.getBaseline(RIL_TEXTLINE),
        bbox: ri.getBoundingBox(RIL_TEXTLINE),
      };
      para.lines.push(textline);
    }
    if (ri.IsAtBeginningOf(RIL_WORD)) {
      const fontInfo = ri.getWordFontAttributes();
      const wordDir = ri.WordDirection();
      word = {
        symbols: [],
        choices: [],

        text: ri.GetUTF8Text(RIL_WORD),
        confidence: ri.Confidence(RIL_WORD),
        baseline: ri.getBaseline(RIL_WORD),
        bbox: ri.getBoundingBox(RIL_WORD),

        is_numeric: !!ri.WordIsNumeric(),
        in_dictionary: !!ri.WordIsFromDictionary(),
        direction: enumToString(wordDir, 'DIR'),
        language: ri.WordRecognitionLanguage(),

        is_bold: fontInfo.is_bold,
        is_italic: fontInfo.is_italic,
        is_underlined: fontInfo.is_underlined,
        is_monospace: fontInfo.is_monospace,
        is_serif: fontInfo.is_serif,
        is_smallcaps: fontInfo.is_smallcaps,
        font_size: fontInfo.pointsize,
        font_id: fontInfo.font_id,
        font_name: fontInfo.font_name,
      };
      const wc = new TessModule.WordChoiceIterator(ri);
      do {
        word.choices.push({
          text: wc.GetUTF8Text(),
          confidence: wc.Confidence(),
        });
      } while (wc.Next());
      TessModule.destroy(wc);
      textline.words.push(word);
    }

    // let image = null;
    // var pix = ri.GetBinaryImage(TessModule.RIL_SYMBOL)
    // var image = pix2array(pix);
    // // for some reason it seems that things stop working if you destroy pics
    // TessModule._pixDestroy(TessModule.getPointer(pix));
    if (ri.IsAtBeginningOf(RIL_SYMBOL)) {
      symbol = {
        choices: [],
        image: null,
        text: ri.GetUTF8Text(RIL_SYMBOL),
        confidence: ri.Confidence(RIL_SYMBOL),
        baseline: ri.getBaseline(RIL_SYMBOL),
        bbox: ri.getBoundingBox(RIL_SYMBOL),
        is_superscript: !!ri.SymbolIsSuperscript(),
        is_subscript: !!ri.SymbolIsSubscript(),
        is_dropcap: !!ri.SymbolIsDropcap(),
      };
      word.symbols.push(symbol);
      const ci = new TessModule.ChoiceIterator(ri);
      do {
        symbol.choices.push({
          text: ci.GetUTF8Text(),
          confidence: ci.Confidence(),
        });
      } while (ci.Next());
      // TessModule.destroy(i);
    }
  } while (ri.Next(RIL_SYMBOL));
  TessModule.destroy(ri);

  return {
    text: api.GetUTF8Text(),
    hocr: tessjs_create_hocr === '1' ? deindent(api.GetHOCRText()) : null,
    tsv: tessjs_create_tsv === '1' ? api.GetTSVText() : null,
    box: tessjs_create_box === '1' ? api.GetBoxText() : null,
    unlv: tessjs_create_unlv === '1' ? api.GetUNLVText() : null,
    osd: tessjs_create_osd === '1' ? api.GetOsdText() : null,
    confidence: api.MeanTextConf(),
    blocks,
    psm: enumToString(api.GetPageSegMode(), 'PSM'),
    oem: enumToString(api.oem(), 'OEM'),
    version: api.Version(),
  };
};

const recognize = async function(image, params) {
  let lang = params && params.lang ? params.lang : defaultParams.lang;
  params = params && params.params ? params.params : defaultParams.params;
  loadLanguages(lang);
  const api = new TessModule.TessBaseAPI();
  api.Init(null, lang, CONSTANTS.OEM.DEFAULT);
  setParameters(api, params);
  const ptr = TessModule._malloc(image.length * Uint8Array.BYTES_PER_ELEMENT);
  TessModule.HEAPU8.set(image, ptr);
  const pix = TessModule._pixReadMem(ptr, image.length);
  if (TessModule.getValue(pix + (7 * 4), 'i32') === 0) {
    /*
     * Set a yres default value to prevent warning from tesseract
     * See kMinCredibleResolution in tesseract/src/ccstruct/publictypes.h
     */
    TessModule.setValue(pix + (7 * 4), 300, 'i32');
  }
  const [w, h] = Array(2).fill(0)
    .map((v, idx) => (
      TessModule.getValue(pix + (idx * 4), 'i32')
    ));
  api.SetImage(pix);
  api.Recognize()
  let text = dump(TessModule, api, params);
  text = circularize(text)
  api.End();
  TessModule._free(ptr);
  return text;
}


module.exports = recognize;