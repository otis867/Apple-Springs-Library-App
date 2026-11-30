Text recognition models used to read book covers, spines and printed ISBN lines (on this computer, no internet).

PP-OCRv4_det.onnx               PaddleOCR PP-OCRv4 text detection (finds where text is)
                                from npm package @gutenye/ocr-models 1.x (assets/ch_PP-OCRv4_det_infer.onnx)
en_PP-OCRv5_mobile_rec.onnx     PaddleOCR PP-OCRv5 English text recognition (reads each line)
ppocrv5_en_dict.txt             its character list
                                from https://huggingface.co/monkt/paddleocr-onnx (languages/english/)

Original models: PaddlePaddle/PaddleOCR — https://github.com/PaddlePaddle/PaddleOCR — Apache License 2.0.
Converted to ONNX by the sources above (Apache-2.0). Run with ONNX Runtime (MIT).

Chosen by measurement: on 24 realistic phone photos of covers and spines (tilted, blurred, uneven light, spines
either way up), the right book was in the top 3 Open Library results for 24/24 with these models, versus 12/24 with
the previous reader (Tesseract), 15/24 with PaddleOCR's Chinese+English recognizer and 18/24 with the larger
PP-OCRv5 server detector (which was also ~10x slower).

SHA-256:
30a86f5731181461d08021402766601e4302a9b9b9666be8aff402696339cdff  PP-OCRv4_det.onnx
4e16deb22c4da6468bdca539b2cd3c8687825538b67109177c47d359ab994cd7  en_PP-OCRv5_mobile_rec.onnx
e025a66d31f327ba0c232e03f407ae8d105e1e709e7ccb3f408aa778c24e70d6  ppocrv5_en_dict.txt
